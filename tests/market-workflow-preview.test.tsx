// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarketWorkflowPreview } from "../src/renderer/components/MarketWorkflowPreview";

afterEach(cleanup);

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: hi
    - id: code
      type: script
      deps: [plan]
      run: echo ok
`;

describe("MarketWorkflowPreview", () => {
  it("renders DAG nodes from yaml and shows props on click", () => {
    render(<MarketWorkflowPreview yamlText={YAML} />);
    expect(screen.getByTestId("market-workflow-preview")).toBeTruthy();
    expect(screen.getByTestId("market-wf-node-plan")).toBeTruthy();
    expect(screen.getByTestId("market-wf-node-code")).toBeTruthy();
    fireEvent.click(screen.getByTestId("market-wf-node-plan"));
    expect(screen.getByTestId("market-workflow-preview-props").textContent).toMatch(/prompt/);
  });

  it("shows empty state for non-workflow text", () => {
    render(<MarketWorkflowPreview yamlText="not a workflow" />);
    expect(screen.getByRole("status").textContent).toMatch(/无法解析|Cannot parse/);
  });
});
