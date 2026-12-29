import { dirname, relative, resolve, sep } from 'node:path';

/**
 * The runtime runs agents, and will be shared with other products. NetroBot is built on it, so
 * NetroBot can import the runtime and never the other way round.
 *
 * Everything in the folders below belongs to the runtime, but for these files.
 */
export const netrobotFiles = [
  'packages/contracts/src/api.ts',
  'packages/core/src/index.ts',
  'packages/core/src/netrobot.ts',
  'packages/core/src/documents',
  'packages/core/src/product-data',
  ...[
    'changes',
    'channels',
    'documents',
    'gateways',
    'intro',
    'main-agent',
    'packs',
    'profile',
    'scheduler',
    'sessions',
    'starters',
    'tips',
    'updates',
  ].map((name) => `packages/core/src/services/${name}.ts`),
];

const runtimeFolders = [
  'packages/contracts/src',
  'packages/plugin-sdk/src',
  'packages/core/src',
  'plugins/agents',
  'plugins/framework',
  'plugins/gateways',
  'plugins/memory',
  'plugins/models',
  'plugins/safety',
];

const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);

function isRuntime(path) {
  return (
    !/\.test\.tsx?$/.test(path) &&
    !within(path, 'packages/core/src/testing') &&
    runtimeFolders.some((folder) => within(path, folder)) &&
    !netrobotFiles.some((file) => within(path, file))
  );
}

function refused(root, file, target) {
  const path = (full) => relative(root, full).split(sep).join('/');
  if (!isRuntime(path(file))) return false;
  if (target.startsWith('.')) {
    const imported = path(resolve(dirname(file), target)).replace(/\.js$/, '.ts');
    return netrobotFiles.some((netrobot) => within(imported, netrobot));
  }
  if (!target.startsWith('@netrobot/')) return false;
  return !/^@netrobot\/(contracts$|plugin-sdk(\/|$))/.test(target);
}

/** Keeps the runtime free of NetroBot, so that another product can use it. */
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      netrobot:
        '"{{target}}" is part of NetroBot, and the runtime cannot import it. Have NetroBot pass in what is needed.',
    },
  },
  create(context) {
    const check = (source) => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
      if (refused(context.cwd, context.filename, source.value)) {
        context.report({ node: source, messageId: 'netrobot', data: { target: source.value } });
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
