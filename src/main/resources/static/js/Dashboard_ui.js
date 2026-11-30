document.addEventListener('DOMContentLoaded', async () => {
    const manager = new DashboardManager();
    const projectList = document.getElementById('projectList');
    const importFileInput = document.getElementById('importFile');
    const newProjectNameInput = document.getElementById('newProjectName');
    const createBtn = document.getElementById('createBtn');
    const statusEl = document.getElementById('status');
    const loginStatus = document.getElementById('loginStatus');
    const loginLink = document.getElementById('loginLink');
    const logoutForm = document.getElementById('logoutForm');
    let pendingAction = false;

    function showStatus(msg) {
        statusEl.textContent = msg;
    }

    async function renderLoginStatus() {
        try {
            const response = await fetch('/api/current-user', { credentials: 'same-origin' });
            if (!response.ok) throw new Error('Unable to check login status');
            const user = await response.json();
            if (user.authenticated) {
                loginStatus.textContent = `Logged in as ${user.username} (${user.role}).`;
                loginLink.hidden = true;
                logoutForm.hidden = false;
            } else {
                loginStatus.textContent = 'Not logged in.';
                loginLink.hidden = false;
                logoutForm.hidden = true;
            }
        } catch (error) {
            loginStatus.textContent = 'Login status unavailable.';
            loginLink.hidden = false;
            logoutForm.hidden = true;
            console.error('Error checking login status:', error);
        }
    }

    async function renderList() {
        const projects = await manager.getProjects();
        projectList.replaceChildren();
        const items = Array.isArray(projects) ? projects : Object.values(projects);

        if (items.length === 0) {
            const li = document.createElement('li');
            li.textContent = 'No saved projects found. Import a MIDI file or create a new project above.';
            projectList.appendChild(li);
            return;
        }

        items.forEach(proj => {
            const li = document.createElement('li');
            li.style.cssText = 'margin: 10px 0; padding: 12px; background: #fff; border: 1px solid #cbd5e1; border-radius: 6px; display: flex; align-items: center; justify-content: space-between;';

            const info = document.createElement('span');
            const updatedAt = proj.updatedAt || proj.updated_at || new Date().toISOString();
            const role = proj.role
                ? proj.role.charAt(0) + proj.role.slice(1).toLowerCase()
                : 'Unknown';
            const sharedBy = proj.role !== 'OWNER' && proj.sharedBy
                ? ` Shared by: ${proj.sharedBy}.`
                : '';
            info.textContent = `${proj.name} (Role: ${role}. Updated: ${new Date(updatedAt).toLocaleString()}).${sharedBy}`;

            const buttonGroup = document.createElement('div');

            // Load button -> routes to the backend project view
            const loadBtn = document.createElement('button');
            loadBtn.textContent = 'Load in editor';
            loadBtn.type = 'button';
            loadBtn.style.marginRight = '8px';
            loadBtn.onclick = () => {
                window.location.href = `/project/${proj.id}`;
            };

            // Download MIDI button (client-side export helper)
            const exportBtn = document.createElement('button');
            exportBtn.textContent = 'Download MIDI';
            exportBtn.type = 'button';
            exportBtn.style.marginRight = '8px';
            exportBtn.onclick = async () => {
                try {
                    const project = await manager.getProject(proj.id);
                    const rawData = typeof project.projectData === 'string'
                        ? JSON.parse(project.projectData)
                        : project.projectData;
                    if (!rawData || typeof rawData !== 'object') {
                        throw new Error('Project has no valid MIDI data.');
                    }
                    const seq = new NoteSequence(rawData.stepCount || 16, rawData.ppq || 480);
                    seq.name = project.name;
                    seq.tracks = rawData.tracks;
                    seq.tempos = rawData.tempos;
                    seq.timeSignatures = rawData.timeSignatures;
                    seq.importInfo = rawData.importInfo;
                    (rawData.notes || []).forEach(n => seq.addNote(n));

                    const { bytes } = MidiIO.encode(seq);
                    const blob = new Blob([bytes], { type: 'audio/midi' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    const base = project.name
                        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
                        .trim().replace(/\.(mid|midi)$/i, '').replace(/[. ]+$/, '') || 'JukeBox Song';
                    a.download = `${base}.mid`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                    showStatus(`Downloaded "${a.download}".`);
                } catch (err) {
                    showStatus(`Export error: ${err.message}`);
                }
            };

            const forms = [];
            buttonGroup.append(loadBtn, exportBtn);
            const addAction = (label, details) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = label;
                button.onclick = () => { window.location.href = details; };
                buttonGroup.append(button);
            };

            function addForm({ label, prompt, inputValue, validate, submit, success }) {
                const action = document.createElement('button');
                action.type = 'button';
                action.textContent = label;
                const form = document.createElement('form');
                form.className = `${label.toLowerCase()}-project-form`;
                form.id = `${label.toLowerCase()}-project-${proj.id}`;
                form.hidden = true;
                action.setAttribute('aria-controls', form.id);
                action.setAttribute('aria-expanded', 'false');
                const description = document.createElement(inputValue === undefined ? 'p' : 'label');
                description.textContent = prompt;
                const input = inputValue === undefined ? null : document.createElement('input');
                if (input) {
                    input.type = 'text';
                    input.required = true;
                    input.autocomplete = 'off';
                    if (label === 'Rename') input.maxLength = 200;
                    description.append(input);
                }
                const confirm = document.createElement('button');
                confirm.type = 'submit';
                confirm.textContent = label === 'Rename' ? 'Save' : `Confirm ${label}`;
                const cancel = document.createElement('button');
                cancel.type = 'button';
                cancel.textContent = 'Cancel';
                cancel.className = 'secondary';
                const feedback = document.createElement('p');
                feedback.className = 'project-action-feedback';
                feedback.setAttribute('role', 'status');
                form.setAttribute('aria-label', `${label} ${proj.name}`);
                form.append(description, confirm, cancel, feedback);

                action.onclick = () => {
                    const open = form.hidden;
                    form.hidden = !open;
                    action.setAttribute('aria-expanded', String(open));
                    feedback.textContent = '';
                    if (open) {
                        if (input) input.value = inputValue;
                        (input ?? cancel).focus();
                        input?.select();
                    }
                };
                cancel.onclick = () => {
                    if (pendingAction) return;
                    action.onclick();
                    action.focus();
                };
                form.onkeydown = (event) => {
                    if (event.key === 'Escape' && !pendingAction) {
                        event.preventDefault();
                        cancel.onclick();
                    }
                };
                form.onsubmit = async (event) => {
                    event.preventDefault();
                    if (form.hidden || pendingAction) return;
                    const value = input?.value;
                    const error = validate?.(value);
                    if (error) {
                        feedback.textContent = error;
                        input.focus();
                        input.select();
                        return;
                    }
                    pendingAction = true;
                    action.disabled = confirm.disabled = cancel.disabled = true;
                    if (input) input.disabled = true;
                    feedback.textContent = '';
                    try {
                        await submit(value);
                        form.hidden = true;
                        action.setAttribute('aria-expanded', 'false');
                        try {
                            await renderList();
                            showStatus(success);
                        } catch (refreshError) {
                            showStatus(`${success} Could not refresh projects. Reload the dashboard for the latest list.`);
                        }
                        statusEl.focus();
                    } catch (requestError) {
                        feedback.textContent = `${label} failed: ${requestError.message}`;
                    } finally {
                        pendingAction = false;
                        action.disabled = confirm.disabled = cancel.disabled = false;
                        if (input) input.disabled = false;
                        if (!form.hidden) (input ?? confirm).focus();
                    }
                };
                buttonGroup.append(action);
                forms.push(form);
            }

            if (proj.role === 'OWNER') addAction('Share', `/project/${proj.id}/share`);
            if (proj.role === 'OWNER' || proj.role === 'EDITOR') {
                addForm({
                    label: 'Rename', prompt: 'New name', inputValue: proj.name,
                    validate: (value) => !value.trim() || value.trim().length > 200
                        ? 'Enter a project name from 1 to 200 characters.' : '',
                    submit: (value) => manager.renameProject(proj.id, value.trim(), proj.version),
                    success: 'Project renamed.'
                });
            }
            if (proj.role === 'OWNER') {
                addForm({
                    label: 'Delete', prompt: `Type “${proj.name}” to permanently delete this project.`, inputValue: '',
                    validate: (value) => value !== proj.name ? 'Enter the exact project name to confirm deletion.' : '',
                    submit: () => manager.deleteProject(proj.id),
                    success: 'Project deleted.'
                });
            }
            if (proj.role === 'EDITOR' || proj.role === 'VIEWER') {
                addForm({
                    label: 'Leave', prompt: `Leave “${proj.name}”? You will lose access until invited again.`,
                    submit: () => manager.leaveProject(proj.id),
                    success: 'You left the project.'
                });
            }
            li.append(info, buttonGroup, ...forms);
            projectList.appendChild(li);
        });
    }

    createBtn.onclick = async () => {
        const name = newProjectNameInput.value.trim() || 'Untitled Project';
        const defaultSeq = new NoteSequence(16, 480);
        defaultSeq.name = name;
        
        try {
            const newId = await manager.createProject(name, defaultSeq.toJSON());
            newProjectNameInput.value = '';
            window.location.href = `/project/${newId}`;
        } catch (err) {
            showStatus(`Creation failed: ${err.message}`);
        }
    };

    importFileInput.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const buffer = await file.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            const { sequence } = MidiIO.parse(bytes);
            const projectName = file.name.replace(/\.[^/.]+$/, '');
            
            const newId = await manager.createProject(projectName, sequence.toJSON());
            importFileInput.value = '';
            window.location.href = `/project/${newId}`;
        } catch (err) {
            showStatus(`Import failed: ${err.message}`);
        }
    };

    await renderLoginStatus();
    showStatus('Loading projects from database…');
    try {
        await renderList();
        showStatus('Ready.');
    } catch (error) {
        showStatus(`Could not load projects: ${error.message}`);
    }
});
