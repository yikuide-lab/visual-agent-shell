import { useStore } from "../store";
import { WorkflowProblemPromptModal } from "./WorkflowProblemPromptModal";

/**
 * 全局宿主：库面板 / executor 武装 / 欢迎页等路径经 startArmed* 闸门后，
 * 把 workflowProblemPrompt 暂存渲染为输入弹窗。
 */
export function WorkflowProblemPromptHost() {
  const pending = useStore((s) => s.workflowProblemPrompt);
  const dismiss = useStore((s) => s.dismissWorkflowProblemPrompt);
  const confirm = useStore((s) => s.confirmWorkflowProblemPrompt);

  if (!pending) return null;

  return (
    <WorkflowProblemPromptModal
      workflowName={pending.workflowName}
      needsProblem={pending.needsProblem}
      slots={pending.slots}
      onCancel={dismiss}
      onConfirm={(problem, params) => {
        void confirm(problem, params);
      }}
    />
  );
}
