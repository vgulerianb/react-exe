import { McpServer } from "@modelcontextprotocol/server";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { handleRenderReactComponent } from "./handler.js";
import { TEMPLATE_HTML, TEMPLATE_URI } from "./template.js";

const capabilityManifest = z
  .object({
    network: z
      .array(z.string())
      .optional()
      .describe(
        'Hosts the component may talk to, e.g. ["api.example.com", "*.example.com", "self"]. Omit/empty = no network.'
      ),
    libraries: z
      .array(z.string())
      .optional()
      .describe(
        'Import specifiers the component may use, e.g. ["date-fns", "@radix-ui/*"]. react/react-dom are always allowed.'
      ),
  })
  .optional()
  .describe(
    "Capability manifest, deny-by-default. Undeclared fetch/imports are blocked before rendering."
  );

export const createServer = (): McpServer => {
  const server = new McpServer({
    name: "@slaps/react-exe-mcp",
    version: "0.1.0",
  });

  registerAppTool(
    server,
    "render_react_component",
    {
      title: "Render React component",
      description:
        "Render an AI-generated React component as an interactive MCP App. " +
        "Code is capability-checked before it runs: declare every network host " +
        "and library it uses in `capabilities`, or the render is blocked. " +
        "The component must default-export a React component and may use hooks, " +
        "inline styles, and the `props` you pass.",
      inputSchema: z.object({
        code: z
          .string()
          .optional()
          .describe("Single-file TSX/JSX source, default-exporting a component."),
        files: z
          .array(
            z.object({
              name: z.string(),
              content: z.string(),
              isEntry: z.boolean().optional(),
            })
          )
          .optional()
          .describe("Multi-file project instead of `code`."),
        props: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("JSON-serializable props for the component."),
        title: z.string().optional().describe("Title shown by the host."),
        capabilities: capabilityManifest,
        enableTailwind: z
          .boolean()
          .optional()
          .describe("Load Tailwind Play CDN inside the component."),
      }),
      _meta: { ui: { resourceUri: TEMPLATE_URI } },
    },
    async (args) => handleRenderReactComponent(args)
  );

  registerAppResource(
    server,
    "react-exe renderer",
    TEMPLATE_URI,
    {
      description:
        "Predeclared template that renders capability-checked React components.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          csp: {
            // Artifact runtime (React + declared libraries) loads from
            // esm.sh. Everything else is denied by the host; the artifact
            // file's own CSP further restricts egress to declared hosts.
            connectDomains: ["https://esm.sh"],
            resourceDomains: ["https://esm.sh"],
          },
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: TEMPLATE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: TEMPLATE_HTML,
          _meta: {
            ui: {
              csp: {
                connectDomains: ["https://esm.sh"],
                resourceDomains: ["https://esm.sh"],
              },
            },
          },
        },
      ],
    })
  );

  return server;
};
