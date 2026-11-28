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
        projectList.replaceChildren();
        showStatus('Loading projects from database...');
        
        const projects = await manager.getProjects();
        const items = Array.isArray(projects) ? projects : Object.values(projects);

        if (items.length === 0) {
            const li = document.createElement('li');
            li.textContent = 'No saved projects found. Import a MIDI file or create a new project above.';
            projectList.appendChild(li);
            showStatus('Ready.');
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
                    a.download = `${project.name}.mid`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                    showStatus(`Downloaded "${project.name}.mid".`);
                } catch (err) {
                    showStatus(`Export error: ${err.message}`);
                }
            };

            // Rename button
            const renameBtn = document.createElement('button');
            renameBtn.textContent = 'Rename';
            renameBtn.type = 'button';
            renameBtn.style.marginRight = '8px';

            const renameForm = document.createElement('form');
            renameForm.className = 'rename-project-form';
            renameForm.hidden = true;

            const renameLabel = document.createElement('label');
            renameLabel.textContent = 'New name';
            const renameInput = document.createElement('input');
            renameInput.type = 'text';
            renameInput.value = proj.name;
            renameInput.required = true;
            renameInput.maxLength = 200;
            renameInput.setAttribute('aria-label', `New name for ${proj.name}`);

            const saveRenameBtn = document.createElement('button');
            saveRenameBtn.type = 'submit';
            saveRenameBtn.textContent = 'Save';

            const cancelRenameBtn = document.createElement('button');
            cancelRenameBtn.type = 'button';
            cancelRenameBtn.textContent = 'Cancel';
            cancelRenameBtn.className = 'secondary';

            renameBtn.onclick = () => {
                renameForm.hidden = false;
                renameBtn.hidden = true;
                renameInput.focus();
                renameInput.select();
            };
            cancelRenameBtn.onclick = () => {
                renameForm.hidden = true;
                renameBtn.hidden = false;
                renameInput.value = proj.name;
            };
            renameForm.onsubmit = async event => {
                event.preventDefault();
                const newName = renameInput.value.trim();
                if (!newName) {
                    renameInput.focus();
                    return;
                }
                saveRenameBtn.disabled = true;
                try {
                    await manager.renameProject(proj.id, newName, proj.version);
                    await renderList();
                    showStatus('Project renamed successfully.');
                } catch (err) {
                    showStatus(`Rename failed: ${err.message}`);
                    saveRenameBtn.disabled = false;
                }
            };
            renameLabel.appendChild(renameInput);
            renameForm.append(renameLabel, saveRenameBtn, cancelRenameBtn);

            const shareBtn = document.createElement('button');
            shareBtn.textContent = 'Share';
            shareBtn.type = 'button';
            shareBtn.style.marginRight = '8px';
            shareBtn.onclick = () => {
                window.location.href = `/project/${proj.id}/share`;
            };

            const deleteBtn = document.createElement('button');
            deleteBtn.textContent = 'Delete';
            deleteBtn.type = 'button';
            deleteBtn.className = 'delete-project-button';

            const deleteForm = document.createElement('form');
            deleteForm.className = 'delete-project-form';
            deleteForm.hidden = true;

            const deleteLabel = document.createElement('label');
            deleteLabel.textContent = `Type "${proj.name}" to delete:`;
            const deleteNameInput = document.createElement('input');
            deleteNameInput.type = 'text';
            deleteNameInput.required = true;
            deleteNameInput.autocomplete = 'off';
            deleteNameInput.setAttribute('aria-label', `Confirm deletion of ${proj.name}`);

            const confirmDeleteBtn = document.createElement('button');
            confirmDeleteBtn.type = 'submit';
            confirmDeleteBtn.textContent = 'Confirm Delete';

            const cancelDeleteBtn = document.createElement('button');
            cancelDeleteBtn.type = 'button';
            cancelDeleteBtn.textContent = 'Cancel';
            cancelDeleteBtn.className = 'secondary';

            deleteBtn.onclick = () => {
                deleteForm.hidden = false;
                deleteBtn.hidden = true;
                deleteNameInput.focus();
            };
            cancelDeleteBtn.onclick = () => {
                deleteForm.hidden = true;
                deleteBtn.hidden = false;
                deleteNameInput.value = '';
            };
            deleteForm.onsubmit = async event => {
                event.preventDefault();
                if (deleteNameInput.value.trim() !== proj.name) {
                    showStatus(`Deletion cancelled: enter the exact project name "${proj.name}".`);
                    deleteNameInput.select();
                    return;
                }
                confirmDeleteBtn.disabled = true;
                try {
                    const success = await manager.deleteProject(proj.id);
                    if (success) {
                        await renderList();
                        showStatus('Project deleted.');
                    } else {
                        showStatus('Failed to delete project.');
                        confirmDeleteBtn.disabled = false;
                    }
                } catch (err) {
                    showStatus(`Delete failed: ${err.message}`);
                    confirmDeleteBtn.disabled = false;
                }
            };
            deleteLabel.appendChild(deleteNameInput);
            deleteForm.append(deleteLabel, confirmDeleteBtn, cancelDeleteBtn);

            const leaveBtn = document.createElement('button');
            leaveBtn.textContent = 'Leave';
            leaveBtn.type = 'button';
            leaveBtn.style.marginRight = '8px';
            leaveBtn.onclick = async () => {
                if (confirm(`Leave project "${proj.name}"?`)) {
                    try {
                        await manager.leaveProject(proj.id);
                        await renderList();
                        showStatus('Project left successfully.');
                    } catch (err) {
                        showStatus(`Leave failed: ${err.message}`);
                    }
                }
            };

            buttonGroup.append(loadBtn, exportBtn);
            if (proj.role === 'OWNER') {
                buttonGroup.append(shareBtn);
            }
            if (proj.role === 'OWNER' || proj.role === 'EDITOR') {
                buttonGroup.append(renameBtn);
            }
            if (proj.role === 'EDITOR' || proj.role === 'VIEWER') {
                buttonGroup.append(leaveBtn);
            }
            buttonGroup.append(deleteBtn);
            li.append(info, buttonGroup, renameForm, deleteForm);
            projectList.appendChild(li);
        });
        showStatus('Ready.');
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
    await renderList();
});