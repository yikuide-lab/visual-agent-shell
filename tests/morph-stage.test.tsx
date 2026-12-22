// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { MorphStage } from "../src/renderer/components/MorphStage";

afterEach(() => cleanup());

function MountProbe({ onMount }: { onMount: () => void }) {
  useEffect(() => {
    onMount();
  }, [onMount]);
  return <span data-testid="probe">ok</span>;
}

describe("MorphStage", () => {
  it("暴露 data-morph-view 等于 viewKey", () => {
    render(
      <MorphStage viewKey="chat-s1-designer">
        <div>child</div>
      </MorphStage>,
    );
    const stage = screen.getByTestId("morph-stage");
    expect(stage.getAttribute("data-morph-view")).toBe("chat-s1-designer");
  });

  it("viewKey 变化时子树 remount", () => {
    let mounts = 0;
    function Host({ viewKey }: { viewKey: string }) {
      return (
        <MorphStage viewKey={viewKey}>
          <MountProbe onMount={() => { mounts += 1; }} />
        </MorphStage>
      );
    }
    const { rerender } = render(<Host viewKey="chat" />);
    expect(mounts).toBe(1);
    rerender(<Host viewKey="workflow-library" />);
    expect(mounts).toBe(2);
    expect(screen.getByTestId("morph-stage").getAttribute("data-morph-view")).toBe("workflow-library");
  });
});
