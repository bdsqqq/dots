// pi loads this through the "pi" manifest in ./package.json. `rea` is the
// launcher from ./default.nix, which carries the analysis-engine environment.
interface McpHost {
  registerMcpServer(name: string, config: { command: string; args: string[] }): void;
}

export default function rea(pi: McpHost): void {
  pi.registerMcpServer("rea", { command: "rea", args: ["mcp"] });
}
