import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { mergeFrameTrees } from '../../edge-extension/debugger-session-manager.mjs';
import { evaluateFrameAction, readFrameSnapshots } from '../../edge-extension/page-reader.mjs';
import { pageSnapshotExpression } from '../../edge-extension/page-snapshot.mjs';
import { clickAtFramePoint, pressNavigationKey } from '../../edge-extension/visual-actions.mjs';

describe.skipIf(process.platform !== 'win32' || process.env.JJ_PC_NATIVE_TESTS !== '1')(
  'Edge browser regressions',
  () => {
    let browser;
    let server;
    let origin;

    beforeAll(async () => {
      server = createServer((request, response) => {
        if (request.url === '/redirect') {
          response.writeHead(302, { location: '/frame' });
          response.end();
          return;
        }
        response.setHeader('content-type', 'text/html');
        response.end(
          request.url === '/frame'
            ? '<button id="apply" onmousedown="document.body.dataset.trusted=event.isTrusted" onkeydown="if(event.key===\'ArrowRight\')document.body.dataset.expanded=event.isTrusted" onclick="document.getElementById(\'state\').textContent=\'Applied\'">Apply</button><p id="state">Ready</p>'
            : `<h1>Frame fixture</h1>
             <iframe id="report" name="duplicate" style="width:600px;height:300px" src="http://localhost:${server.address().port}/redirect"></iframe>
             <iframe id="hidden" name="duplicate" hidden src="http://localhost:${server.address().port}/redirect"></iframe>`,
        );
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin = `http://127.0.0.1:${server.address().port}`;
      browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--site-per-process'] });
    }, 30_000);

    afterAll(async () => {
      try {
        if (browser) await browser.close();
      } finally {
        if (server) {
          await new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
            server.closeAllConnections();
          });
        }
      }
    }, 30_000);

    it('reads and clicks a redirected OOPIF without inspecting its hidden same-name sibling', async () => {
      const page = await browser.newPage();
      try {
        await page.goto(origin);
        await page.frameLocator('#report').locator('#apply').waitFor();
        const root = await page.context().newCDPSession(page);
        const rootTree = (await root.send('Page.getFrameTree')).frameTree;
        expect(rootTree.childFrames ?? []).toHaveLength(0);
        const sessions = new Map();
        const trees = [];
        for (const frame of page.frames().filter((frame) => frame !== page.mainFrame())) {
          const session = await page.context().newCDPSession(frame);
          const tree = (await session.send('Page.getFrameTree')).frameTree;
          trees.push(tree);
          sessions.set(tree.frame.id, session);
        }
        const getFrameTree = async () => ({ frameTree: mergeFrameTrees(rootTree, trees) });
        const target = { tabId: 7 };
        const resolveTarget = async (frameId) => ({ tabId: 7, sessionId: frameId });
        const evaluatedFrames = [];
        const send = async (target, method, params = {}) => {
          if (method === 'Runtime.evaluate' && target.sessionId) evaluatedFrames.push(target.sessionId);
          return (target.sessionId ? sessions.get(target.sessionId) : root).send(method, params);
        };
        const result = await readFrameSnapshots(
          send,
          target,
          () => pageSnapshotExpression(true),
          12,
          resolveTarget,
          getFrameTree,
        );
        expect(result.discoveredFrameCount).toBe(3);
        expect(result.frames).toHaveLength(2);
        const report = result.frames[1];
        expect(report.ok).toBe(true);
        expect(report.value.text).toContain('Ready');
        expect(new Set(evaluatedFrames)).toEqual(new Set([report.frameId]));
        await evaluateFrameAction(
          send,
          target,
          report.frameId,
          '(() => { document.querySelector("#apply").click(); return { ok: true }; })()',
          () => pageSnapshotExpression(false),
          12,
          resolveTarget,
          getFrameTree,
        );
        expect(await page.frameLocator('#report').locator('#state').textContent()).toBe('Applied');
      } finally {
        await page.close();
      }
    }, 30_000);

    it('returns unique selectors and hierarchy states without hidden controls or field values', async () => {
      const page = await browser.newPage();
      try {
        const nested = (text) => '<div>'.repeat(7) + `<button>${text}</button>` + '</div>'.repeat(7);
        await page.setContent(`
        ${'<div role="group" tabindex="0" style="height:1px;overflow:hidden">Passive report container</div>'.repeat(120)}
        <main>${nested('Header action')}${nested('My Report Bookmarks')}</main>
        <div role="combobox" aria-label="Strategic Pillar" aria-expanded="true"></div>
        <div role="treeitem" aria-label="AI" aria-expanded="true" aria-checked="mixed"></div>
        <div role="checkbox" aria-label="Copilot Studio" aria-checked="false"></div>
        <div aria-hidden="true"><button>Hidden Create</button></div>
        <input aria-label="Search" value="private typed value">
        <input type="password" aria-label="Password" value="private secret">
      `);
        await page.addStyleTag({ content: '[role] { display: block; width: 200px; height: 24px; }' });
        const snapshot = await page.evaluate(pageSnapshotExpression(true));
        expect(snapshot.controlsTruncated).toBe(false);
        expect(snapshot.controls.some((control) => control.label === 'Passive report container')).toBe(false);
        expect(snapshot.controls.find((control) => control.label === 'AI')).toMatchObject({
          role: 'treeitem',
          checked: 'mixed',
          expanded: 'true',
        });
        expect(snapshot.controls.find((control) => control.label === 'Copilot Studio')).toMatchObject({
          role: 'checkbox',
          checked: 'false',
        });
        expect(snapshot.controls.some((control) => control.label === 'Hidden Create')).toBe(false);
        expect(snapshot.controls.some((control) => control.label === 'Password')).toBe(false);
        expect(JSON.stringify(snapshot)).not.toContain('private typed value');
        expect(JSON.stringify(snapshot)).not.toContain('private secret');
        for (const control of snapshot.controls) {
          expect(typeof control.selector).toBe('string');
          expect(await page.locator(control.selector).count()).toBe(1);
        }
        const bookmark = snapshot.controls.find((control) => control.label === 'My Report Bookmarks');
        expect(await page.locator(bookmark.selector).textContent()).toBe('My Report Bookmarks');
      } finally {
        await page.close();
      }
    });

    it('dispatches trusted pointer clicks to both cross-process and scaled same-process frames', async () => {
      const page = await browser.newPage();
      try {
        await page.goto(origin);
        await page.evaluate((url) => {
          const frame = document.createElement('iframe');
          frame.id = 'same-process';
          frame.src = url + '/frame';
          frame.style.cssText = 'margin:20px;width:600px;height:120px;transform:scale(.8);transform-origin:top left';
          document.body.append(frame);
        }, origin);
        for (const id of ['report', 'same-process']) {
          await page
            .frameLocator('#' + id)
            .locator('#apply')
            .waitFor();
          const handle = await page.locator('#' + id).elementHandle();
          const frame = await handle.contentFrame();
          const session = await page.context().newCDPSession(id === 'report' ? frame : page);
          const tree = (await session.send('Page.getFrameTree')).frameTree;
          const frameId =
            id === 'report'
              ? tree.frame.id
              : tree.childFrames.find((child) => child.frame.url === origin + '/frame').frame.id;
          const point = await frame.locator('#apply').evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          });
          await clickAtFramePoint(
            (_target, method, params) => session.send(method, params),
            { tabId: 7 },
            frameId,
            point,
          );
          expect(await frame.locator('body').getAttribute('data-trusted')).toBe('true');
          expect(await frame.locator('#state').textContent()).toBe('Applied');
          await frame.locator('#apply').focus();
          await pressNavigationKey(
            (_target, method, params) => session.send(method, params),
            { tabId: 7 },
            'ArrowRight',
          );
          expect(await frame.locator('body').getAttribute('data-expanded')).toBe('true');
        }
      } finally {
        await page.close();
      }
    });

    it('reads an active modal inside an aria-hidden app without exposing background controls', async () => {
      const page = await browser.newPage();
      try {
        await page.setContent(`
          <div aria-hidden="true">
            <button>Background action</button>
            <div role="dialog" aria-modal="true">
              <button aria-label="Close bookmark panel">Close</button>
              <button style="display:none">Hidden dialog action</button>
              <div aria-hidden="true"><button>Hidden child</button></div>
            </div>
          </div>
        `);
        const snapshot = await page.evaluate(pageSnapshotExpression(true));
        expect(snapshot.controls.map((control) => control.label)).toEqual(['Close bookmark panel']);
      } finally {
        await page.close();
      }
    });
  },
);
