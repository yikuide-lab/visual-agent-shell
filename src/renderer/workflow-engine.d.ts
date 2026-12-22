declare module "*/resources/workflow-engine/engine/models.js" {
  export function parseWorkflow(content: string): Promise<unknown>;
  export function validateWorkflow(workflow: unknown): {
    ok: boolean;
    errors: { code?: string; path: string; message: string; severity?: string }[];
  };
  export function engineCapabilities(): unknown;
}
