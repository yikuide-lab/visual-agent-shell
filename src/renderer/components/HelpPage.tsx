import { useEffect } from "react";
import { CircleHelp } from "lucide-react";
import { useTranslation } from "../i18n";
import { formatShortcutsInText } from "../shortcuts";
import logoUrl from "../../../assets/logo.png";

/** pi 的安装命令与内核注册表 hint 一致，不随界面语言改写。 */
const PI_INSTALL = "npm install -g @earendil-works/pi-coding-agent";

const TOPICS: { id: string; title: string; body: string; command?: string }[] = [
  {
    id: "what",
    title: "应用做什么",
    body: "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。",
  },
  {
    id: "start",
    title: "开始一次会话",
    body: "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。",
  },
  {
    id: "builtin",
    title: "没有命令行内核时",
    body: "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。",
  },
  {
    id: "provider",
    title: "配置自己的套餐",
    body: "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。",
  },
  {
    id: "workflow",
    title: "获取工作流",
    body: "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。",
  },
  {
    id: "kernel",
    title: "需要改代码时安装内核",
    body: "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。",
    command: PI_INSTALL,
  },
  {
    id: "after",
    title: "进入会话之后",
    body: "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。",
  },
];

/** 欢迎页与命令面板共用的使用帮助。关闭后回到打开前的主视图。 */
export function HelpPage({ onClose }: { onClose: () => void }) {
  const t = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="welcome">
      <div className="welcome-card welcome-dialog welcome-help" data-testid="help-page">
        <div className="welcome-logo">
          <img src={logoUrl} alt="" width={44} height={44} />
        </div>
        <div className="welcome-dialog-head">
          <h1>
            <CircleHelp size={16} aria-hidden /> {t("使用帮助")}
          </h1>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="help-close"
            onClick={onClose}
          >
            {t("关闭使用帮助")}
          </button>
        </div>
        <p className="welcome-hint help-lead">
          {t("了解如何开始会话、配置套餐、获取工作流和安装内核。")}
        </p>
        <nav className="help-toc" aria-label={t("目录")}>
          {TOPICS.map((topic) => (
            <button
              key={topic.id}
              type="button"
              onClick={() => document.getElementById(`help-${topic.id}`)?.scrollIntoView({ block: "start" })}
            >
              {t(topic.title)}
            </button>
          ))}
        </nav>
        <div className="welcome-dialog-body help-body">
          {TOPICS.map((topic) => (
            <section key={topic.id} id={`help-${topic.id}`} className="help-section">
              <h2>{t(topic.title)}</h2>
              <p>{formatShortcutsInText(t(topic.body))}</p>
              {topic.command ? (
                <code className="help-cmd" aria-label={t("推荐的 pi 安装命令")}>
                  {topic.command}
                </code>
              ) : null}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
