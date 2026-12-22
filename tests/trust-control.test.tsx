// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  extractPermissionMeta,
  matchPermissionAllowRule,
  resolvePermission,
  type PermissionAllowRule,
} from "../src/shared/permission-policy";
import { revertGitFile } from "../src/main/git-porcelain";
import { PermissionModal } from "../src/renderer/components/PermissionModal";
import { FilePanel } from "../src/renderer/components/FilePanel";
import { ConfirmHost } from "../src/renderer/components/ui/ConfirmHost";
import { useStore } from "../src/renderer/store";
import type { PermissionRequest } from "../src/shared/protocol";

afterEach(() => {
  cleanup();
});

describe("permission-policy persistent allow rules", () => {
  const bashReq: PermissionRequest = {
    id: "req-1",
    toolCallId: "tc-1",
    title: "Run bash command",
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
    raw: {
      toolCall: {
        title: "Run bash command",
        kind: "execute",
        rawInput: { command: "npm test -- --run", path: "package.json" },
      },
    },
  };

  it("extracts command, path, risk, and suggestedRule from raw request", () => {
    const meta = extractPermissionMeta(bashReq);
    expect(meta.command).toBe("npm test -- --run");
    expect(meta.path).toBe("package.json");
    expect(meta.risk).toBe("write");
    expect(meta.suggestedRule).toEqual({ scope: "command", pattern: "npm test" });
  });

  it("matches saved command/tool rules and respects readonly mode priority", () => {
    const rules: PermissionAllowRule[] = [
      { id: "command:npm test", scope: "command", pattern: "npm test", createdAt: "2026-12-19T00:00:00Z" },
    ];
    expect(matchPermissionAllowRule(bashReq, rules)?.id).toBe("command:npm test");

    const allowDec = resolvePermission("default", "deliberative", bashReq, rules);
    expect(allowDec.policy).toBe("allow-rule");
    expect(allowDec.autoDecide).toBe("allow");

    // readonly mode must still override saved allow rules
    const readonlyDec = resolvePermission("readonly", "realtime", bashReq, rules);
    expect(readonlyDec.policy).toBe("auto-reject");
    expect(readonlyDec.autoDecide).toBe("reject");
  });
});

describe("PermissionModal rich UI & remember rule", () => {
  it("renders risk badge, full command/path, saves rule on allow, and logs rejection reason", async () => {
    const respondMock = vi.fn().mockResolvedValue(undefined);
    const updateSettingsMock = vi.fn().mockResolvedValue(undefined);
    useStore.setState({
      respondPermission: respondMock,
      updateSettings: updateSettingsMock,
      appNotices: [],
      settings: { permissionAllowRules: [] } as never,
    });

    const req: PermissionRequest = {
      id: "req-2",
      toolCallId: "tc-2",
      title: "Run shell",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
      raw: {
        toolCall: {
          kind: "execute",
          rawInput: { command: "git status --short", path: "/repo" },
        },
      },
    };

    render(<PermissionModal session={{ meta: { sessionId: "s1" }, permissions: [req] }} />);

    expect(screen.getByTestId("permission-modal").getAttribute("role")).toBe("alertdialog");
    expect(screen.getByTestId("permission-risk-badge").textContent).toContain("写入 / 执行");
    expect(screen.getByTestId("permission-command").textContent).toBe("git status --short");
    expect(screen.getByTestId("permission-path").textContent).toBe("/repo");

    // Check remember rule & click allow
    const checkbox = screen.getByTestId("permission-remember-rule").querySelector("input")!;
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByText("允许本次"));

    await waitFor(() => expect(updateSettingsMock).toHaveBeenCalledTimes(1));
    const savedArg = updateSettingsMock.mock.calls[0][0] as { permissionAllowRules: PermissionAllowRule[] };
    expect(savedArg.permissionAllowRules[0]?.pattern).toBe("git status");
    expect(respondMock).toHaveBeenCalledWith("s1", "req-2", "allow");

    // Rejection reason posts a visible app notice via notifyApp
    fireEvent.change(screen.getByTestId("permission-reject-reason"), { target: { value: "不需要执行" } });
    fireEvent.click(screen.getByText("拒绝"));
    await waitFor(() =>
      expect(useStore.getState().appNotices.some((n) => n.message.includes("不需要执行"))).toBe(true),
    );
  });
});

describe("revertGitFile & FilePanel file-level change review", () => {
  it("restores tracked modified files, removes untracked files, and blocks path traversal", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vas-p1-git-"));
    try {
      execFileSync("git", ["init"], { cwd: tmp, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmp, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmp, stdio: "ignore" });
      const trackedFile = path.join(tmp, "a.txt");
      fs.writeFileSync(trackedFile, "hello\n", "utf8");
      execFileSync("git", ["add", "a.txt"], { cwd: tmp, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: tmp, stdio: "ignore" });

      // Modify tracked file
      fs.writeFileSync(trackedFile, "modified\n", "utf8");
      const r1 = await revertGitFile(tmp, "a.txt");
      expect(r1).toEqual({ ok: true, action: "restored" });
      expect(fs.readFileSync(trackedFile, "utf8")).toBe("hello\n");

      // Create untracked file and remove it
      const untrackedFile = path.join(tmp, "new.txt");
      fs.writeFileSync(untrackedFile, "draft\n", "utf8");
      const r2 = await revertGitFile(tmp, "new.txt");
      expect(r2).toEqual({ ok: true, action: "removed" });
      expect(fs.existsSync(untrackedFile)).toBe(false);

      // Create newly staged file (not in HEAD) and remove it cleanly
      const stagedNew = path.join(tmp, "staged-new.txt");
      fs.writeFileSync(stagedNew, "staged\n", "utf8");
      execFileSync("git", ["add", "staged-new.txt"], { cwd: tmp, stdio: "ignore" });
      const rStaged = await revertGitFile(tmp, "staged-new.txt");
      expect(rStaged).toEqual({ ok: true, action: "removed" });
      expect(fs.existsSync(stagedNew)).toBe(false);

      // Path traversal blocked
      const r3 = await revertGitFile(tmp, "../outside.txt");
      expect(r3.ok).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders file-level Accept and Reject controls in FilePanel changes tab using ConfirmHost", async () => {
    const revertMock = vi.fn().mockResolvedValue({ ok: true, action: "restored" });
    const refreshGitMock = vi.fn().mockResolvedValue(undefined);
    const diffMock = vi.fn().mockResolvedValue({ ok: true, diff: "@@ -1 +1 @@\n-old\n+new" });

    useStore.setState({
      filePanelOpen: true,
      activeSessionId: "s-rev",
      sessions: {
        "s-rev": {
          meta: { sessionId: "s-rev", cwd: "/tmp/repo", workspaceId: "ws-rev", title: "Test", kernel: "claude" },
        } as never,
      },
      workspaceUi: { "ws-rev": { fileTab: "changes" } } as never,
      gitByCwd: {
        "/tmp/repo": {
          cwd: "/tmp/repo",
          ok: true,
          dirty: true,
          insertions: 3,
          deletions: 1,
          sampledAt: Date.now(),
          files: [{ path: "src/a.ts", status: "M", insertions: 3, deletions: 1 }],
        },
      },
      bridge: {
        gitDiff: diffMock,
        gitRevertFile: revertMock,
        fsList: vi.fn().mockResolvedValue({ entries: [] }),
        fsReadFile: vi.fn().mockResolvedValue({ content: "" }),
      } as never,
      refreshGit: refreshGitMock,
    });

    render(
      <>
        <FilePanel />
        <ConfirmHost />
      </>,
    );

    expect(screen.getByTestId("git-review-summary").textContent).toContain("1 个变更文件");
    // Accept file toggles aria-pressed
    const acceptBtn = screen.getByTestId("git-accept-src/a.ts");
    expect(acceptBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(acceptBtn);
    expect(acceptBtn.getAttribute("aria-pressed")).toBe("true");

    // Reject file opens ConfirmHost (not window.confirm) and calls gitRevertFile on confirm
    fireEvent.click(screen.getByTestId("git-reject-src/a.ts"));
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vas-confirm-ok"));

    await waitFor(() => expect(revertMock).toHaveBeenCalledWith({ sessionId: "s-rev", path: "src/a.ts" }));
    expect(refreshGitMock).toHaveBeenCalledWith("s-rev");
  });
});
