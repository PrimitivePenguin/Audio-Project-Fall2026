class DashboardManager {
    async requireOk(response, fallback) {
        if (response.ok) return response;
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.error === 'string' ? body.error : fallback);
    }

    async getProjects() {
        const response = await fetch('/api/projects', { credentials: 'same-origin' });
        return (await this.requireOk(response, 'Failed to fetch projects')).json();
    }

    async getProject(id) {
        try {
            const response = await fetch(`/api/projects/${id}`, {
                credentials: 'same-origin'
            });
            await this.requireOk(response, 'Failed to fetch project');
            return await response.json();
        } catch (error) {
            console.error('Error fetching project:', error);
            throw error;
        }
    }

    async createProject(name, sequenceJson) {
        try {
            const response = await fetch('/api/projects', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name || 'Untitled Project',
                    projectData: typeof sequenceJson === 'string' ? sequenceJson : JSON.stringify(sequenceJson)
                })
            });
            if (!response.ok) throw new Error('Failed to create project');
            const project = await response.json();
            return project.id;
        } catch (error) {
            console.error('Error creating project:', error);
            throw error;
        }
    }

    async renameProject(id, newName, currentVersion) {
        try {
            const response = await fetch(`/api/projects/${id}`, {
                method: 'PUT',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: newName,
                    version: currentVersion
                })
            });
            await this.requireOk(response, 'Failed to rename project');
        } catch (error) {
            console.error('Error renaming project:', error);
            throw error;
        }
    }

    async shareProject(id, usernameOrEmail, role) {
        try {
            const response = await fetch(`/api/projects/${id}/collaborators`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ usernameOrEmail, role })
            });
            await this.requireOk(response, 'Failed to share project');
        } catch (error) {
            console.error('Error sharing project:', error);
            throw error;
        }
    }

    async leaveProject(id) {
        try {
            const response = await fetch(`/api/projects/${id}/leave`, {
                method: 'POST',
                credentials: 'same-origin'
            });
            await this.requireOk(response, 'Failed to leave project');
        } catch (error) {
            console.error('Error leaving project:', error);
            throw error;
        }
    }

    async deleteProject(id) {
        const response = await fetch(`/api/projects/${id}`, { method: 'DELETE', credentials: 'same-origin' });
        await this.requireOk(response, 'Failed to delete project');
    }

    async getCollaborators(id) {
        const response = await fetch(`/api/projects/${id}/collaborators`, {
            credentials: 'same-origin'
        });
        await this.requireOk(response, 'Failed to fetch collaborators');
        return await response.json();
    }

    async removeCollaborator(id, userId) {
        const response = await fetch(`/api/projects/${id}/collaborators/${userId}`, {
            method: 'DELETE',
            credentials: 'same-origin'
        });
        await this.requireOk(response, 'Failed to remove collaborator');
    }

    async changeCollaboratorRole(id, userId, role) {
        const response = await fetch(`/api/projects/${id}/collaborators/${userId}`, {
            method: 'PATCH',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role })
        });
        await this.requireOk(response, 'Failed to update collaborator role');
    }
}
