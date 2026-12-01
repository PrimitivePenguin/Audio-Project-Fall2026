const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEditorHarness } = require('./editor-test-support');

const event = { preventDefault() {} };
const response = (data, ok = true) => ({ ok, json: async () => data });

async function page(script, fetch) {
    const h = createEditorHarness();
    await h.ready;
    const document = h.scope.document;
    document.querySelector = () => ({ dataset: { projectId: 'song' } });
    const create = document.createElement;
    document.createElement = (tag) => {
        const node = create(tag);
        node.select = () => { node.selectedText = true; };
        return node;
    };
    h.scope.fetch = fetch;
    for (const file of ['DashboardManager.js', script]) {
        const js = path.join(__dirname, '../../main/resources/static/js', file);
        vm.runInContext(fs.readFileSync(js, 'utf8'), h.scope);
    }
    await h.documentListeners.DOMContentLoaded();
    await new Promise(setImmediate);
    return document;
}

test('dashboard forms follow project roles, validate, cancel with Escape and submit once', async () => {
    const projects = ['OWNER', 'EDITOR', 'VIEWER'].map((role) => ({ id: role, role, name: role, version: 4 }));
    const calls = [];
    let finishRename;
    const document = await page('Dashboard_ui.js', async (url, options) => {
        if (url === '/api/current-user') return response({ authenticated: true });
        if (url === '/api/projects') return response(projects);
        calls.push([url, options]);
        if (options.method === 'PUT') return new Promise((resolve) => { finishRename = resolve; });
        return response(null);
    });
    const rows = () => document.getElementById('projectList').children;
    const [owner, editor, viewer] = rows();
    const actions = (row) => row.children[1].children;
    assert.deepEqual(actions(owner).map((item) => item.textContent), ['Load in editor', 'Download MIDI', 'Share', 'Rename', 'Delete']);
    assert.deepEqual(actions(editor).map((item) => item.textContent), ['Load in editor', 'Download MIDI', 'Rename', 'Leave']);
    assert.deepEqual(actions(viewer).map((item) => item.textContent), ['Load in editor', 'Download MIDI', 'Leave']);

    const rename = editor.children[2];
    actions(editor)[2].onclick();
    const input = rename.children[0].children[0];
    assert.equal(document.activeElement, input);
    input.value = '   ';
    await rename.onsubmit(event);
    assert.match(rename.children[3].textContent, /Enter a project name/);
    input.value = ' Revised ';
    const pending = rename.onsubmit(event);
    await rename.onsubmit(event);
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0][1].body), { name: 'Revised', version: 4 });
    finishRename(response({}));
    await pending;
    assert.match(document.getElementById('status').textContent, /renamed/);

    const currentOwner = rows()[0];
    actions(currentOwner)[4].onclick();
    const deletion = currentOwner.children[3];
    const exactName = deletion.children[0].children[0];
    exactName.value = 'wrong';
    await deletion.onsubmit(event);
    assert.equal(calls.length, 1);
    deletion.onkeydown({ ...event, key: 'Escape' });
    assert.equal(deletion.hidden, true);
    assert.equal(document.activeElement, actions(currentOwner)[4]);
    actions(currentOwner)[4].onclick();
    exactName.value = 'OWNER';
    await deletion.onsubmit(event);
    assert.equal(calls[1][1].method, 'DELETE');

    const currentViewer = rows()[2];
    actions(currentViewer)[2].onclick();
    const leave = currentViewer.children[2];
    assert.equal(document.activeElement.textContent, 'Cancel');
    assert.equal(calls.length, 2);
    await leave.onsubmit(event);
    assert.equal(calls[2][0], '/api/projects/VIEWER/leave');
});

test('dashboard MIDI download does not duplicate an existing extension', async () => {
    const document = await page('Dashboard_ui.js', async (url) => {
        if (url === '/api/current-user') return response({ authenticated: false });
        if (url === '/api/projects') return response([{ id: 'song', role: 'OWNER', name: 'My Song.mid' }]);
        if (url === '/api/projects/song') {
            return response({
                name: 'My Song.mid',
                projectData: JSON.stringify({ stepCount: 16, ppq: 480,
                    tracks: [{ id: 'piano', name: 'Piano', channel: 0, program: 0 }], notes: [],
                    tempos: [{ ticks: 0, bpm: 120 }], timeSignatures: [{ ticks: 0, timeSignature: [4, 4] }] })
            });
        }
        throw new Error(`Unexpected request: ${url}`);
    });
    const links = [];
    const createElement = document.createElement.bind(document);
    document.createElement = (tagName) => {
        const element = createElement(tagName);
        if (tagName === 'a') {
            element.click = () => {};
            links.push(element);
        }
        return element;
    };
    const download = document.getElementById('projectList').children[0].children[1].children[1];
    await download.onclick();
    assert.equal(links[0].download, 'My Song.mid');
    assert.match(document.getElementById('status').textContent, /^Downloaded/);
});

test('sharing distinguishes invite success from refresh failure and preserves role and removal request outcomes', async () => {
    let failRefresh = false;
    let failRole = true;
    let invitation;
    let rows = [{ role: 'OWNER', userId: 1, displayName: 'Owner' }, { role: 'VIEWER', userId: 2, displayName: 'Guest' }];
    const document = await page('ShareProject.js', async (url, { method = 'GET', body }) => {
        if (url.endsWith('/song')) return response({ name: 'Project', role: 'OWNER' });
        if (method === 'GET') return failRefresh ? response({ error: 'Offline' }, false) : response(rows);
        if (method === 'POST') {
            invitation = JSON.parse(body);
            return invitation.usernameOrEmail === 'Missing' ? response({ error: 'User not found' }, false) : response({});
        }
        if (method === 'PATCH') {
            if (failRole) return response({ error: 'Denied' }, false);
            rows[1].role = JSON.parse(body).role;
            return response({});
        }
        rows = rows.slice(0, 1);
        return response(null);
    });
    const el = (id) => document.getElementById(id);
    const invite = el('inviteForm');
    const identifier = el('inviteIdentifier');
    el('inviteRole').value = 'VIEWER';
    identifier.value = '  ';
    await invite.onsubmit(event);
    assert.equal(invitation, undefined);
    identifier.value = 'Missing';
    await invite.onsubmit(event);
    assert.match(el('inviteStatus').textContent, /Invitation failed: User not found/);
    assert.equal(identifier.value, 'Missing');
    identifier.value = ' Guest ';
    failRefresh = true;
    await invite.onsubmit(event);
    assert.deepEqual(invitation, { usernameOrEmail: 'Guest', role: 'VIEWER' });
    assert.equal(identifier.value, '');
    assert.match(el('inviteStatus').textContent, /Invitation sent to Guest/);
    assert.match(el('shareStatus').textContent, /Could not refresh collaborators: Offline/);

    const [role, remove] = el('collaboratorList').children[1].children[1].children;
    assert.equal(role.getAttribute('aria-label'), 'Role for Guest');
    role.value = 'EDITOR';
    await role.onchange();
    assert.equal(role.value, 'VIEWER');
    assert.match(el('shareStatus').textContent, /Role update failed: Denied/);
    failRole = false;
    role.value = 'EDITOR';
    await role.onchange();
    assert.equal(rows[1].role, 'EDITOR');
    await remove.onclick();
    assert.equal(el('collaboratorList').children.length, 1);
    assert.match(el('shareStatus').textContent, /Removed Guest.*Could not refresh collaborators/);
    failRefresh = false;
    await el('refreshCollaborators').onclick();
    assert.equal(el('collaboratorList').children.length, 1);
});

for (const role of ['EDITOR', 'VIEWER']) {
    test(`${role} can see sharing roles but cannot manage them`, async () => {
        const document = await page('ShareProject.js', async (url) => response(url.endsWith('/song')
            ? { name: 'Project', role } : [{ userId: 2, role, displayName: 'Guest' }]));
        assert.equal(document.getElementById('inviteSection').hidden, true);
        const actions = document.getElementById('collaboratorList').children[0].children[1];
        assert.deepEqual(actions.children.map((child) => child.tagName), ['SPAN']);
    });
}
