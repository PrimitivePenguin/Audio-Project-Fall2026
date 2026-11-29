document.addEventListener('DOMContentLoaded', async () => {
    const manager = new DashboardManager();
    const projectId = document.querySelector('main[data-project-id]').dataset.projectId;
    const projectTitle = document.getElementById('projectTitle');
    const inviteSection = document.getElementById('inviteSection');
    const inviteForm = document.getElementById('inviteForm');
    const identifierInput = document.getElementById('inviteIdentifier');
    const roleInput = document.getElementById('inviteRole');
    const inviteButton = document.getElementById('inviteButton');
    const inviteStatus = document.getElementById('inviteStatus');
    const collaboratorList = document.getElementById('collaboratorList');
    const listStatus = document.getElementById('shareStatus');
    const refreshButton = document.getElementById('refreshCollaborators');
    let isOwner = false;
    let busy = false;
    let rowControls = [];

    function report(region, message, failed = false) {
        region.textContent = message;
        region.classList.toggle('request-error', failed);
    }

    async function runRequest(task, focusTarget) {
        if (busy) return;
        busy = true;
        for (const input of [identifierInput, roleInput, inviteButton, refreshButton, ...rowControls]) {
            input.disabled = true;
        }
        try {
            await task();
        } finally {
            busy = false;
            for (const input of [identifierInput, roleInput, inviteButton, refreshButton, ...rowControls]) {
                input.disabled = false;
            }
            focusTarget?.focus();
        }
    }

    function makeCollaborator(collaborator) {
        const { displayName, userId, role } = collaborator;
        const item = document.createElement('li');
        const identity = document.createElement('strong');
        identity.textContent = displayName;
        const actions = document.createElement('div');
        actions.className = 'collaborator-actions';
        item.append(identity, actions);

        if (!isOwner || role === 'OWNER') {
            const roleLabel = document.createElement('span');
            roleLabel.textContent = role[0] + role.slice(1).toLowerCase();
            actions.append(roleLabel);
            return item;
        }

        const select = document.createElement('select');
        select.setAttribute('aria-label', `Role for ${displayName}`);
        for (const value of ['EDITOR', 'VIEWER']) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = value[0] + value.slice(1).toLowerCase();
            select.append(option);
        }
        select.value = role;
        let savedRole = role;
        select.onchange = () => runRequest(async () => {
            const requestedRole = select.value;
            try {
                await manager.changeCollaboratorRole(projectId, userId, requestedRole);
                savedRole = requestedRole;
                report(listStatus, `Role updated for ${displayName}.`);
            } catch (error) {
                select.value = savedRole;
                report(listStatus, `Role update failed: ${error.message}`, true);
            }
        }, select);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${displayName} from the project`);
        remove.onclick = () => runRequest(async () => {
            try {
                await manager.removeCollaborator(projectId, userId);
            } catch (error) {
                report(listStatus, `Remove failed: ${error.message}`, true);
                return;
            }
            item.remove();
            rowControls = rowControls.filter((control) => control !== remove && control !== select);
            await refreshCollaborators(`Removed ${displayName}.`);
        }, listStatus);
        actions.append(select, remove);
        rowControls.push(select, remove);
        select.disabled = remove.disabled = busy;
        return item;
    }

    async function refreshCollaborators(success = '') {
        try {
            const collaborators = await manager.getCollaborators(projectId);
            rowControls = [];
            collaboratorList.replaceChildren(...collaborators.map(makeCollaborator));
            report(listStatus, success || (collaborators.some(({ role }) => role !== 'OWNER') ? '' : 'No collaborators yet.'));
        } catch (error) {
            const failure = `Could not refresh collaborators: ${error.message}`;
            report(listStatus, success ? `${success} ${failure}` : failure, true);
        }
    }

    inviteForm.onsubmit = (event) => {
        event.preventDefault();
        if (!isOwner || busy) return;
        const identifier = identifierInput.value.trim();
        const role = roleInput.value;
        if (!identifier || !['VIEWER', 'EDITOR'].includes(role)) {
            report(inviteStatus, 'Enter a username or email and choose Viewer or Editor.', true);
            identifierInput.focus();
            return;
        }
        return runRequest(async () => {
            report(inviteStatus, 'Sending invitation…');
            try {
                await manager.shareProject(projectId, identifier, role);
            } catch (error) {
                report(inviteStatus, `Invitation failed: ${error.message}`, true);
                return;
            }
            identifierInput.value = '';
            report(inviteStatus, `Invitation sent to ${identifier}.`);
            await refreshCollaborators();
        }, identifierInput);
    };

    try {
        const project = await manager.getProject(projectId);
        projectTitle.textContent = `Share "${project.name}"`;
        isOwner = project.role === 'OWNER';
        inviteSection.hidden = !isOwner;
        refreshButton.hidden = false;
        refreshButton.onclick = () => runRequest(() => refreshCollaborators(), refreshButton);
        await runRequest(() => refreshCollaborators());
    } catch (error) {
        report(listStatus, `Could not load project: ${error.message}`, true);
    }
});
