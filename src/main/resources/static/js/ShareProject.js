document.addEventListener('DOMContentLoaded', async () => {
    const manager = new DashboardManager();
    const main = document.querySelector('main[data-project-id]');
    const projectId = main.dataset.projectId;
    const projectTitle = document.getElementById('projectTitle');
    const inviteForm = document.getElementById('inviteForm');
    const identifierInput = document.getElementById('inviteIdentifier');
    const roleInput = document.getElementById('inviteRole');
    const collaboratorList = document.getElementById('collaboratorList');
    const status = document.getElementById('shareStatus');
    let isOwner = false;

    function showStatus(message) {
        status.textContent = message;
    }

    async function loadProject() {
        const project = await manager.getProject(projectId);
        projectTitle.textContent = `Share "${project.name}"`;
        isOwner = project.role === 'OWNER';
        if (!isOwner) {
            inviteForm.hidden = true;
        }
        return project;
    }

    async function renderCollaborators() {
        collaboratorList.replaceChildren();
        showStatus('Loading collaborators...');
        try {
            const collaborators = await manager.getCollaborators(projectId);
            if (collaborators.length === 0) {
                showStatus('No collaborators yet.');
                return;
            }

            collaborators.forEach(collaborator => {
                const item = document.createElement('li');
                const identity = document.createElement('strong');
                identity.textContent = collaborator.displayName;

                const actions = document.createElement('div');
                actions.className = 'collaborator-actions';

                if (collaborator.role === 'OWNER') {
                    const ownerLabel = document.createElement('span');
                    ownerLabel.textContent = 'Owner';
                    actions.append(ownerLabel);
                } else if (isOwner) {
                    const roleSelect = document.createElement('select');
                    ['EDITOR', 'VIEWER'].forEach(role => {
                        const option = document.createElement('option');
                        option.value = role;
                        option.textContent = role.charAt(0) + role.slice(1).toLowerCase();
                        option.selected = collaborator.role === role;
                        roleSelect.appendChild(option);
                    });
                    roleSelect.onchange = async () => {
                        try {
                            await manager.changeCollaboratorRole(projectId, collaborator.userId, roleSelect.value);
                            showStatus(`${collaborator.displayName}'s role updated.`);
                        } catch (error) {
                            showStatus(`Role update failed: ${error.message}`);
                            await renderCollaborators();
                        }
                    };

                    const removeButton = document.createElement('button');
                    removeButton.type = 'button';
                    removeButton.textContent = 'Remove';
                    removeButton.onclick = async () => {
                        try {
                            await manager.removeCollaborator(projectId, collaborator.userId);
                            await renderCollaborators();
                            showStatus(`${collaborator.displayName} removed.`);
                        } catch (error) {
                            showStatus(`Remove failed: ${error.message}`);
                        }
                    };
                    actions.append(roleSelect, removeButton);
                } else {
                    const roleLabel = document.createElement('span');
                    roleLabel.textContent = collaborator.role.charAt(0) + collaborator.role.slice(1).toLowerCase();
                    actions.append(roleLabel);
                }

                item.append(identity, actions);
                collaboratorList.appendChild(item);
            });
            showStatus('Ready.');
        } catch (error) {
            showStatus(`Could not load collaborators: ${error.message}`);
        }
    }

    try {
        const project = await loadProject();
        await renderCollaborators();
        inviteForm.onsubmit = async event => {
            event.preventDefault();
            const submitButton = inviteForm.querySelector('button[type="submit"]');
            submitButton.disabled = true;
            try {
                await manager.shareProject(projectId, identifierInput.value.trim(), roleInput.value);
                identifierInput.value = '';
                await renderCollaborators();
                showStatus('Project shared successfully.');
            } catch (error) {
                showStatus(`Share failed: ${error.message}`);
            } finally {
                submitButton.disabled = false;
            }
        };
    } catch (error) {
        projectTitle.textContent = 'Share Project';
        showStatus(`Could not load project: ${error.message}`);
        inviteForm.hidden = true;
    }
});
