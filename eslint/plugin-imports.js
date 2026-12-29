import { dirname, relative, resolve, sep } from 'node:path';

/** The only packages of ours that a plugin may import. */
const ours = /^@(netrobot|netro-runtime)\//;
const allowed = /^@netro-runtime\/(contracts|plugin-sdk)(\/|$)/;

/** "plugins/memory/simple/src/a.ts" gives "plugins/memory/simple". */
function pluginFolder(root, file) {
  const parts = relative(root, file).split(sep);
  return parts[0] === 'plugins' && parts.length > 3
    ? resolve(root, ...parts.slice(0, 3))
    : undefined;
}

function problem(root, file, target) {
  const folder = pluginFolder(root, file);
  if (target.startsWith('.')) {
    const path = resolve(dirname(file), target);
    if (folder) return path === folder || path.startsWith(folder + sep) ? undefined : 'outside';
    return relative(root, path).split(sep)[0] === 'plugins' ? 'core' : undefined;
  }
  if (folder && ours.test(target) && !allowed.test(target)) return 'package';
  return undefined;
}

/** Keeps plugins apart, so any one of them can be replaced. */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      outside:
        'A plugin cannot import "{{target}}", which is outside its own folder. Ask the core for the other plugin instead.',
      package:
        'A plugin cannot import "{{target}}". Use @netro-runtime/contracts or @netro-runtime/plugin-sdk.',
      core: 'Only the plugin loader can load "{{target}}". Use the interface in @netro-runtime/contracts.',
    },
  },
  create(context) {
    const check = (source) => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
      const messageId = problem(context.cwd, context.filename, source.value);
      if (messageId) {
        context.report({ node: source, messageId, data: { target: source.value } });
      }
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source ?? node.argument?.literal),
    };
  },
};
