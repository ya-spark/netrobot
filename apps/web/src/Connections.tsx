import { GatewayPages, PythonTools } from '@netro-gateway/core/pages';
import type { Agent, ToolServer } from '@netro-runtime/contracts';
import { useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { guideFor } from './Guide.js';
import { RemovePlugin } from './Library.js';
import { Reply } from './Reply.js';
import { words } from './words.js';

/**
 * The pages of Netro Gateway, which are the same when it runs on its own. Here they show what
 * NetroBot has, and which of its agents use it.
 */
export const GatewaysScreen = (props: { agents: Agent[]; ended?: string | undefined }) => (
  <GatewayPages
    {...props}
    commands
    linkTo={(id) => `#/agent/${id}`}
    guide={(id) => {
      const text = guideFor(id);
      return text && <Reply text={text} />;
    }}
  >
    <PythonTools />
  </GatewayPages>
);

const Title = ({ server }: { server: ToolServer }) => (
  <>
    {server.name}
    {server.problem && <span className="badge bad">{words.state.failed}</span>}
  </>
);

/** Code that brings tools, which a gateway then gives to agents. */
export function ToolPacks({ reload }: { reload(): Promise<void> }) {
  const servers = useLoaded<ToolServer[]>('/api/servers');
  const both = async () => {
    await Promise.all([servers.reload(), reload()]);
  };
  return (
    <>
      <p className="quiet">
        {words.toolPacksNote} <a href="#/gateways">{words.openGateways}</a>
      </p>
      {servers.problem && <p className="notice">{servers.problem}</p>}
      {servers.value
        ?.filter(({ added }) => !added)
        .map((server) => (
          <Fold key={server.id} title={<Title server={server} />} about={server.description}>
            {server.problem && <p className="notice">{server.problem}</p>}
            <ul className="chips">
              {server.tools.map(({ name }) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            <RemovePlugin id={server.id} name={server.name} reload={both} />
          </Fold>
        ))}
      <p>
        <a className="button" href="#/plugins/add">
          {words.addToolPack}
        </a>
      </p>
    </>
  );
}
