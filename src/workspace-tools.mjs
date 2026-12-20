import { Type } from 'typebox';
import { createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition } from '@earendil-works/pi-coding-agent';
import { credential, maxFileSize, workspacePolicy } from './workspace-policy.mjs';

export function workspaceTools(directory, envFile, privateDirectories = []) {
  const { root, check, list } = workspacePolicy(directory, envFile, privateDirectories);
  const fileTools = [
    [createReadToolDefinition(root), 'workspace_read'],
    [createEditToolDefinition(root), 'workspace_edit'],
    [createWriteToolDefinition(root), 'workspace_write']
  ].map(([tool, name]) => ({
    ...tool, name,
    async execute(id, params, signal, update, context) {
      const path = check(params.path, { create: name === 'workspace_write' });
      let content = params.content;
      if (content === undefined) {
        if (params.edits?.length) {
          content = '';
          for (let i = 0; i < params.edits.length; i++) content += (i ? '\n' : '') + params.edits[i].newText;
        } else content = '';
      }
      if (Buffer.byteLength(content) > maxFileSize || credential.test(content)) {
        throw new Error('Content is too large or contains protected credentials.');
      }
      return tool.execute(id, { ...params, path }, signal, update, context);
    }
  }));
  return [...fileTools, {
    name: 'workspace_list', label: 'List workspace directory',
    description: 'List visible entries in a directory inside the coding workspace.',
    parameters: Type.Object({ path: Type.Optional(Type.String()) }, { additionalProperties: false }),
    async execute(_id, { path }) {
      const names = list(path);
      return { content: [{ type: 'text', text: JSON.stringify(names) }], details: {} };
    }
  }];
}
