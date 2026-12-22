import { describe, expect, it } from "vitest";
import { layoutBirdseyeGraph, resolveBirdseyeFlow, edgeAnchors, scrollViewportToNode } from "../src/shared/workflow-birdseye-layout";
import type { ConceptualStep } from "../src/shared/workflow-cdm";

const chain: ConceptualStep[] = [
  { id: "plan", type: "llm", deps: [] },
  { id: "execute", type: "task", deps: ["plan"] },
  { id: "reflect", type: "llm", deps: ["execute"] },
];

describe("workflow-birdseye-layout", () => {
  it("自动：竖长栏选纵向，宽栏选横向", () => {
    expect(resolveBirdseyeFlow("auto", { width: 320, height: 640 })).toBe("vertical");
    expect(resolveBirdseyeFlow("auto", { width: 800, height: 240 })).toBe("horizontal");
    expect(resolveBirdseyeFlow("auto", { width: 0, height: 0 })).toBe("vertical");
    expect(resolveBirdseyeFlow("horizontal", { width: 320, height: 640 })).toBe("horizontal");
  });

  it("纵向排布：秩随 y 增大，同秩靠中", () => {
    const layout = layoutBirdseyeGraph(chain, "vertical", { width: 320, height: 600 });
    expect(layout).not.toBeNull();
    const plan = layout!.positions.get("plan")!;
    const execute = layout!.positions.get("execute")!;
    const reflect = layout!.positions.get("reflect")!;
    expect(execute.y).toBeGreaterThan(plan.y);
    expect(reflect.y).toBeGreaterThan(execute.y);
    expect(layout!.h).toBeGreaterThan(layout!.w * 0.6);
  });

  it("横向排布：秩随 x 增大", () => {
    const layout = layoutBirdseyeGraph(chain, "horizontal", { width: 800, height: 240 });
    const plan = layout!.positions.get("plan")!;
    const execute = layout!.positions.get("execute")!;
    expect(execute.x).toBeGreaterThan(plan.x);
  });

  it("纵向边从下沿接到上沿", () => {
    const a = edgeAnchors("vertical", { x: 0, y: 0 }, { x: 0, y: 60 }, 100, 40);
    expect(a.y1).toBe(40);
    expect(a.y2).toBe(60);
    expect(a.x1).toBe(50);
  });

  it("scrollViewportToNode：不可见则居中，可见则保持", () => {
    const hidden = scrollViewportToNode({
      nodeX: 400,
      nodeY: 800,
      nodeW: 100,
      nodeH: 40,
      zoom: 1,
      viewportW: 200,
      viewportH: 200,
      scrollLeft: 0,
      scrollTop: 0,
      contentW: 600,
      contentH: 1200,
    });
    expect(hidden.top).toBeGreaterThan(0);
    const visible = scrollViewportToNode({
      nodeX: 10,
      nodeY: 10,
      nodeW: 40,
      nodeH: 40,
      zoom: 1,
      viewportW: 200,
      viewportH: 200,
      scrollLeft: 0,
      scrollTop: 0,
      contentW: 400,
      contentH: 400,
    });
    expect(visible.left).toBe(0);
    expect(visible.top).toBe(0);
  });
});
