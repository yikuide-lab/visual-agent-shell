import type { Language } from "./i18n";

/**
 * 使用帮助页词条。键为简体中文源文案。
 */
const EN: Record<string, string> = {
  "使用帮助": "User guide",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "Learn how to start a session, set up your own provider, get workflows, and install an agent.",
  "关闭使用帮助": "Close user guide",
  "目录": "Contents",
  "打开使用帮助": "Open user guide",
  "欢迎页与命令面板": "Welcome screen and command palette",
  "应用做什么": "What this app does",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS is a local agent workspace. Pick a project directory, then start a session with an installed coding agent, chat with Direct model only, or run a workflow. Settings, the AWF marketplace, and the dashboard open from here.",
  "开始一次会话": "Start a session from the welcome screen",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "On the welcome screen, choose a project directory, or Browse… if there is no recent project. Under Session, pick an agent and model, then Start a session. Under Workflow, pick an enabled project or global workflow; the task description can stay empty; then Run workflow. When history exists, Continue above restores a recent session or an archive.",
  "没有命令行内核时": "When no CLI agent is installed",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "Without pi, Claude Code, or another CLI, two built-in capabilities remain. Direct model does not launch a CLI: it calls an enabled provider and is chat only, so it cannot edit files or run commands. The workflow engine ships with the app and runs YAML; with no workflow in the library there are no steps to run.",
  "配置自己的套餐": "Set up your own provider",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "Open Settings → Models & providers. A built-in template only prefills the name and base URL; you enter the API key and at least one model id. You can also skip templates and fill every field yourself. After you enable and save it, Direct model and workflow steps that need a model can call that provider. The key stays on this machine.",
  "获取工作流": "Get workflows",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "Workflows come from the current project's .vca/workflows and from the local global library. Open Workflow or the AWF marketplace from the command palette. Public templates and shared workflows can be browsed and imported without signing in. To register, clone a template into your drafts, or open unpublished items, register or sign in on the marketplace with email and a password of at least 6 characters. The platform address is AWF API Base in Settings; the default is https://awf.seedwill.com.",
  "需要改代码时安装内核": "Install an agent when you need to change code",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "A coding agent is a CLI you install on this machine. The app detects and launches it; you run the installer in your own terminal. If no external agent is present, install pi first: run the command below, then return to the app. The install page in Agent hub lists each agent's instructions. After it is detected, you can select it on the welcome screen. Claude Code, Codex, Gemini CLI, and Qwen Code are other common choices.",
  "推荐的 pi 安装命令": "Suggested pi install command",
  "进入会话之后": "After a session starts",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "Send messages in the composer at the bottom; its toolbar switches agent and model. ⌘K opens the command palette, ⌘, opens Settings, ⌘D opens the dashboard, ⌘B opens files, and ⌘` opens the built-in terminal. The dashboard shows sessions and local status. Notes and the knowledge base stay on this machine and can be cited in discussion.",
  "先配置自己的套餐，用直连模型开始对话":
    "Set up your own provider first, then start a chat with Direct model.",
  "配置套餐": "Set up a provider",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "Public workflows can be browsed and imported from the AWF marketplace without signing in. After you register, you can clone them into your own drafts.",
  "打开市场": "Open marketplace",
  "复制命令": "Copy command",
  "我已安装，重新检测": "I've installed it, check again",
  "稍后再说": "Not now",
};

const ZH_TW: Record<string, string> = {
  "使用帮助": "使用說明",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "了解如何開始工作階段、設定自己的方案、取得工作流程與安裝核心。",
  "关闭使用帮助": "關閉使用說明",
  "目录": "目錄",
  "打开使用帮助": "開啟使用說明",
  "欢迎页与命令面板": "歡迎頁與命令面板",
  "应用做什么": "這個應用做什麼",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS 是本機上的智能體工作台。先選定專案目錄，再用已安裝的編碼核心開工作階段，或只用直連模型對話，或執行一條工作流程。設定、AWF 市集和儀表板都從這裡進入。",
  "开始一次会话": "從歡迎頁開始一次工作階段",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "在歡迎頁選擇專案目錄；沒有最近專案時點「瀏覽…」。在「工作階段」中選擇核心和模型，再點「開始工作階段」。在「工作流程」中選擇已啟用的專案或全域工作流程，任務描述可留空，然後點「啟動工作流程」。已有歷史時，上方「繼續」可還原最近工作階段或封存記錄。",
  "没有命令行内核时": "沒有命令列核心時",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "未安裝 pi、Claude Code 等命令列程式時，應用仍有兩項內建能力。直連模型不啟動命令列，只呼叫你啟用的方案介面，適合純對話，不能改檔案或執行命令。工作流程引擎隨應用附帶，用來跑 YAML；庫裡沒有工作流程時沒有步驟可執行。",
  "配置自己的套餐": "設定自己的方案",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "開啟設定中的「模型與服務方案」。內建範本只預填名稱和介面位址，API Key 與模型 id 由你填寫；也可以不選範本、完全自填。啟用並儲存後，直連模型以及需要模型的工作流程步驟才會呼叫該方案。Key 只保存在本機。",
  "获取工作流": "取得工作流程",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "工作流程來自目前專案的 .vca/workflows，以及本機全域庫。用命令面板開啟「工作流程」或「AWF 市集」。公開範本和共享工作流程可以不登入就瀏覽並匯入到本機。要註冊帳戶、把範本複製到自己的草稿，或查看未公開內容時，在市集頁用電子郵件和密碼註冊或登入，密碼至少 6 位。平台位址在設定的 AWF API Base，預設是 https://awf.seedwill.com。",
  "需要改代码时安装内核": "需要改程式時安裝核心",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "編碼核心是你在本機安裝的命令列程式。應用負責探測和啟動，安裝在你自己的終端機完成。還沒有任何外部核心時，優先安裝 pi：在終端機執行下面的命令，然後回到應用。核心中心的安裝頁列出各核心的安裝說明。裝好後重新探測，即可在歡迎頁選中。也常見的還有 Claude Code、Codex、Gemini CLI 和 Qwen Code。",
  "推荐的 pi 安装命令": "建議的 pi 安裝命令",
  "进入会话之后": "進入工作階段之後",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "在底部輸入框傳送訊息，工具列可以切換核心和模型。⌘K 開啟命令面板，⌘, 開啟設定，⌘D 開啟儀表板，⌘B 開啟檔案面板，⌘` 開啟內建終端機。儀表板查看工作階段與本機狀態。筆記和知識庫保存在本機，討論時可以引用。",
  "先配置自己的套餐，用直连模型开始对话": "先設定自己的方案，用直連模型開始對話",
  "配置套餐": "設定方案",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "公開工作流程可在 AWF 市集免登入瀏覽並匯入；註冊後可複製到自己的草稿",
  "打开市场": "開啟市集",
  "复制命令": "複製命令",
  "我已安装，重新检测": "我已安裝，重新偵測",
  "稍后再说": "稍後再說",
};

const FR: Record<string, string> = {
  "使用帮助": "Guide d'utilisation",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "Apprenez a demarrer une session, configurer votre fournisseur, obtenir des workflows et installer un agent.",
  "关闭使用帮助": "Fermer le guide",
  "目录": "Sommaire",
  "打开使用帮助": "Ouvrir le guide",
  "欢迎页与命令面板": "Ecran d'accueil et palette de commandes",
  "应用做什么": "A quoi sert cette application",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS est un atelier d'agents local. Choisissez un repertoire de projet, puis ouvrez une session avec un agent de code installe, discutez via Modele direct, ou lancez un workflow. Reglages, marche AWF et tableau de bord s'ouvrent d'ici.",
  "开始一次会话": "Demarrer depuis l'accueil",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "Sur l'accueil, choisissez un repertoire, ou Parcourir… s'il n'y a pas de projet recent. Dans Session, choisissez un agent et un modele, puis Demarrer une session. Dans Workflow, choisissez un flux de projet ou global active ; la description peut rester vide ; puis Lancer le workflow. S'il existe un historique, Continuer restaure une session recente ou une archive.",
  "没有命令行内核时": "Sans agent en ligne de commande",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "Sans pi, Claude Code ou un autre CLI, deux capacites integrees restent disponibles. Modele direct ne lance pas de CLI : il appelle un fournisseur active, en conversation seule, sans modifier de fichiers ni executer de commandes. Le moteur de workflow est livre avec l'application et execute du YAML ; sans workflow dans la bibliotheque, aucune etape ne s'execute.",
  "配置自己的套餐": "Configurer votre fournisseur",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "Ouvrez Reglages, puis Modeles et fournisseurs. Un modele integre ne preremplit que le nom et l'URL ; vous saisissez la cle API et au moins un id de modele. Vous pouvez aussi tout remplir vous-meme. Une fois active et enregistre, Modele direct et les etapes de workflow qui ont besoin d'un modele peuvent l'appeler. La cle reste sur cette machine.",
  "获取工作流": "Obtenir des workflows",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "Les workflows viennent de .vca/workflows du projet et de la bibliotheque globale locale. Ouvrez Workflow ou le marche AWF depuis la palette. Les modeles publics et les workflows partages se consultent et s'importent sans connexion. Pour creer un compte, cloner un modele dans vos brouillons ou voir le contenu non public, inscrivez-vous ou connectez-vous sur le marche avec un e-mail et un mot de passe d'au moins 6 caracteres. L'adresse est AWF API Base dans les reglages ; par defaut https://awf.seedwill.com.",
  "需要改代码时安装内核": "Installer un agent pour modifier le code",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "Un agent de code est un CLI que vous installez sur cette machine. L'application le detecte et le lance ; l'installation se fait dans votre terminal. S'il n'y a aucun agent externe, installez d'abord pi : executez la commande ci-dessous, puis revenez. La page d'installation du centre des agents liste les consignes. Une fois detecte, vous pouvez le choisir sur l'accueil. Claude Code, Codex, Gemini CLI et Qwen Code sont d'autres choix courants.",
  "推荐的 pi 安装命令": "Commande d'installation pi suggeree",
  "进入会话之后": "Une fois la session ouverte",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "Envoyez les messages dans le compositeur en bas ; sa barre change d'agent et de modele. ⌘K ouvre la palette, ⌘, les reglages, ⌘D le tableau de bord, ⌘B les fichiers, et ⌘` le terminal integre. Le tableau de bord montre les sessions et l'etat local. Notes et base de connaissances restent sur cette machine et peuvent etre citees.",
  "先配置自己的套餐，用直连模型开始对话":
    "Configurez d'abord votre fournisseur, puis discutez via le modele direct.",
  "配置套餐": "Configurer un fournisseur",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "Les workflows publics se consultent et s'importent sur le marche AWF sans connexion. Apres inscription, vous pouvez les cloner dans vos brouillons.",
  "打开市场": "Ouvrir le marche",
  "复制命令": "Copier la commande",
  "我已安装，重新检测": "Installe, verifier a nouveau",
  "稍后再说": "Plus tard",
};

const DE: Record<string, string> = {
  "使用帮助": "Benutzerhilfe",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "So starten Sie eine Sitzung, richten Ihren Anbieter ein, holen Workflows und installieren einen Agenten.",
  "关闭使用帮助": "Hilfe schliessen",
  "目录": "Inhalt",
  "打开使用帮助": "Benutzerhilfe oeffnen",
  "欢迎页与命令面板": "Startbildschirm und Befehlspalette",
  "应用做什么": "Was diese App tut",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS ist ein lokaler Agenten-Arbeitsplatz. Waehlen Sie ein Projektverzeichnis und starten Sie eine Sitzung mit einem installierten Coding-Agenten, chatten Sie nur mit Direktmodell, oder fuehren Sie einen Workflow aus. Einstellungen, AWF-Markt und Dashboard oeffnen Sie von hier.",
  "开始一次会话": "Vom Startbildschirm aus beginnen",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "Waehlen Sie auf dem Startbildschirm ein Projektverzeichnis, oder Durchsuchen… wenn keins zuletzt geoeffnet wurde. Unter Sitzung waehlen Sie Agent und Modell, dann Sitzung starten. Unter Workflow waehlen Sie einen aktivierten Projekt- oder globalen Workflow; die Aufgabenbeschreibung darf leer bleiben; dann Workflow starten. Bei Verlauf stellt Fortsetzen oben eine letzte Sitzung oder ein Archiv wieder her.",
  "没有命令行内核时": "Wenn kein CLI-Agent installiert ist",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "Ohne pi, Claude Code oder ein anderes CLI bleiben zwei eingebaute Faehigkeiten. Direktmodell startet kein CLI: es ruft einen aktivierten Anbieter auf, nur zum Chatten, ohne Dateien zu aendern oder Befehle auszufuehren. Die Workflow-Engine wird mitgeliefert und fuehrt YAML aus; ohne Workflow in der Bibliothek gibt es keine Schritte.",
  "配置自己的套餐": "Eigenen Anbieter einrichten",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "Oeffnen Sie Einstellungen, Modelle & Anbieter. Eine eingebaute Vorlage fuellt nur Name und Basis-URL vor; Sie tragen den API-Key und mindestens eine Modell-Id ein. Sie koennen die Vorlage auch weglassen und alles selbst ausfuellen. Nach Aktivieren und Speichern koennen Direktmodell und Workflow-Schritte, die ein Modell brauchen, diesen Anbieter rufen. Der Key bleibt auf diesem Rechner.",
  "获取工作流": "Workflows holen",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "Workflows kommen aus .vca/workflows des Projekts und aus der lokalen globalen Bibliothek. Oeffnen Sie Workflow oder den AWF-Markt ueber die Befehlspalette. Oeffentliche Vorlagen und geteilte Workflows lassen sich ohne Anmeldung ansehen und importieren. Zum Registrieren, zum Klonen einer Vorlage in eigene Entwuerfe oder fuer nicht oeffentliche Inhalte registrieren oder anmelden Sie sich im Markt mit E-Mail und einem Passwort von mindestens 6 Zeichen. Die Adresse ist AWF API Base in den Einstellungen; Standard ist https://awf.seedwill.com.",
  "需要改代码时安装内核": "Agent installieren, wenn Code geaendert werden soll",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "Ein Coding-Agent ist ein CLI, das Sie auf diesem Rechner installieren. Die App erkennt und startet es; die Installation laeuft in Ihrem Terminal. Wenn kein externer Agent da ist, installieren Sie zuerst pi: fuehren Sie den Befehl unten aus und kehren Sie zurueck. Die Installationsseite der Agentenzentrale listet die Hinweise. Nach der Erkennung koennen Sie ihn auf dem Startbildschirm waehlen. Claude Code, Codex, Gemini CLI und Qwen Code sind weitere gaengige Optionen.",
  "推荐的 pi 安装命令": "Vorgeschlagener pi-Installationsbefehl",
  "进入会话之后": "Nachdem eine Sitzung laeuft",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "Nachrichten senden Sie im Eingabefeld unten; die Leiste wechselt Agent und Modell. ⌘K oeffnet die Palette, ⌘, die Einstellungen, ⌘D das Dashboard, ⌘B die Dateien und ⌘` das eingebaute Terminal. Das Dashboard zeigt Sitzungen und den lokalen Status. Notizen und Wissensbasis bleiben auf diesem Rechner und koennen in der Diskussion zitiert werden.",
  "先配置自己的套餐，用直连模型开始对话":
    "Richten Sie zuerst Ihren Anbieter ein und starten Sie dann einen Chat mit dem Direktmodell.",
  "配置套餐": "Anbieter einrichten",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "Offentliche Workflows lassen sich im AWF-Markt ohne Anmeldung ansehen und importieren. Nach der Registrierung konnen Sie sie in eigene Entwurfe klonen.",
  "打开市场": "Markt oeffnen",
  "复制命令": "Befehl kopieren",
  "我已安装，重新检测": "Installiert, erneut pruefen",
  "稍后再说": "Spaeter",
};

const ES: Record<string, string> = {
  "使用帮助": "Guia de uso",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "Aprende a iniciar una sesion, configurar tu proveedor, obtener flujos e instalar un agente.",
  "关闭使用帮助": "Cerrar la guia",
  "目录": "Contenido",
  "打开使用帮助": "Abrir la guia de uso",
  "欢迎页与命令面板": "Pantalla de inicio y paleta de comandos",
  "应用做什么": "Que hace esta aplicacion",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS es un espacio de agentes local. Elige un directorio de proyecto y abre una sesion con un agente de codigo instalado, conversa solo con Modelo directo, o ejecuta un flujo. Ajustes, el mercado AWF y el panel se abren desde aqui.",
  "开始一次会话": "Empezar desde el inicio",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "En el inicio, elige un directorio de proyecto, o Examinar… si no hay proyectos recientes. En Sesion, elige agente y modelo, y pulsa Iniciar sesion. En Flujo, elige un flujo de proyecto o global habilitado; la descripcion puede quedar vacia; luego Ejecutar flujo. Si hay historial, Continuar restaura una sesion reciente o un archivo.",
  "没有命令行内核时": "Si no hay un agente de linea de comandos",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "Sin pi, Claude Code u otro CLI, quedan dos capacidades integradas. Modelo directo no lanza un CLI: llama a un proveedor habilitado, solo para conversar, sin editar archivos ni ejecutar comandos. El motor de flujos viene con la aplicacion y ejecuta YAML; si la biblioteca esta vacia, no hay pasos que ejecutar.",
  "配置自己的套餐": "Configura tu propio proveedor",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "Abre Ajustes, Modelos y proveedores. Una plantilla integrada solo rellena el nombre y la URL base; tu escribes la clave API y al menos un id de modelo. Tambien puedes omitir la plantilla y completar todo. Tras activarla y guardarla, Modelo directo y los pasos de flujo que necesitan un modelo pueden llamarla. La clave se queda en este equipo.",
  "获取工作流": "Obtener flujos",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "Los flujos vienen de .vca/workflows del proyecto y de la biblioteca global local. Abre Flujo o el mercado AWF desde la paleta. Las plantillas publicas y los flujos compartidos se pueden ver e importar sin iniciar sesion. Para registrar una cuenta, clonar una plantilla a tus borradores o ver contenido no publico, registrate o entra en el mercado con correo y una contrasena de al menos 6 caracteres. La direccion es AWF API Base en Ajustes; por defecto https://awf.seedwill.com.",
  "需要改代码时安装内核": "Instala un agente para cambiar codigo",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "Un agente de codigo es un CLI que instalas en este equipo. La aplicacion lo detecta y lo arranca; la instalacion la haces en tu terminal. Si no hay ningun agente externo, instala primero pi: ejecuta el comando de abajo y vuelve. La pagina de instalacion del centro de agentes lista las instrucciones. Tras detectarlo, puedes elegirlo en el inicio. Claude Code, Codex, Gemini CLI y Qwen Code son otras opciones habituales.",
  "推荐的 pi 安装命令": "Comando sugerido para instalar pi",
  "进入会话之后": "Despues de abrir una sesion",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "Envia mensajes en el compositor inferior; su barra cambia de agente y modelo. ⌘K abre la paleta, ⌘, los ajustes, ⌘D el panel, ⌘B los archivos y ⌘` el terminal integrado. El panel muestra sesiones y el estado local. Notas y base de conocimiento se quedan en este equipo y se pueden citar en la conversacion.",
  "先配置自己的套餐，用直连模型开始对话":
    "Configura primero tu proveedor y empieza a chatear con el modelo directo.",
  "配置套餐": "Configurar proveedor",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "Los flujos publicos se pueden ver e importar en el mercado AWF sin iniciar sesion. Tras registrarte, puedes clonarlos en tus borradores.",
  "打开市场": "Abrir mercado",
  "复制命令": "Copiar comando",
  "我已安装，重新检测": "Ya lo instale, volver a detectar",
  "稍后再说": "Mas tarde",
};

const KO: Record<string, string> = {
  "使用帮助": "사용 안내",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "세션 시작, 내 제공업체 설정, 워크플로 가져오기, 에이전트 설치 방법을 안내합니다.",
  "关闭使用帮助": "사용 안내 닫기",
  "目录": "목차",
  "打开使用帮助": "사용 안내 열기",
  "欢迎页与命令面板": "시작 화면과 명령 팔레트",
  "应用做什么": "이 앱이 하는 일",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS는 로컬 에이전트 작업 공간입니다. 프로젝트 디렉터리를 고른 뒤, 설치된 코딩 에이전트로 세션을 열거나, 직접 모델로만 대화하거나, 워크플로를 실행합니다. 설정, AWF 마켓, 대시보드는 여기서 엽니다.",
  "开始一次会话": "시작 화면에서 세션 열기",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "시작 화면에서 프로젝트 디렉터리를 고르고, 최근 항목이 없으면 찾아보기…를 누릅니다. 세션에서 에이전트와 모델을 고른 뒤 세션 시작을 누릅니다. 워크플로에서 사용 중인 프로젝트 또는 전역 워크플로를 고르고, 작업 설명은 비워 둔 채 워크플로 실행을 누릅니다. 기록이 있으면 위의 계속하기로 최근 세션이나 보관을 복원합니다.",
  "没有命令行内核时": "CLI 에이전트가 없을 때",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "pi, Claude Code 같은 CLI가 없어도 내장 기능 두 가지가 있습니다. 직접 모델은 CLI를 띄우지 않고 사용 중인 제공업체만 호출하며, 대화만 되므로 파일을 고치거나 명령을 실행하지 않습니다. 워크플로 엔진은 앱에 포함되어 YAML을 실행합니다. 라이브러리에 워크플로가 없으면 실행할 단계가 없습니다.",
  "配置自己的套餐": "내 제공업체 설정",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "설정의 모델 및 제공업체를 엽니다. 기본 템플릿은 이름과 기본 URL만 채웁니다. API 키와 모델 id는 직접 입력합니다. 템플릿 없이 모든 칸을 직접 채워도 됩니다. 사용하도록 저장한 뒤에야 직접 모델과 모델이 필요한 워크플로 단계가 그 제공업체를 호출합니다. 키는 이 기기에만 저장됩니다.",
  "获取工作流": "워크플로 가져오기",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "워크플로는 현재 프로젝트의 .vca/workflows 와 로컬 전역 라이브러리에 있습니다. 명령 팔레트에서 워크플로 또는 AWF 마켓을 엽니다. 공개 템플릿과 공유 워크플로는 로그인 없이 둘러보고 가져올 수 있습니다. 계정을 등록하거나 템플릿을 내 초안으로 복제하거나 비공개 항목을 보려면, 마켓에서 이메일과 6자 이상 비밀번호로 등록하거나 로그인합니다. 주소는 설정의 AWF API Base 이며 기본값은 https://awf.seedwill.com 입니다.",
  "需要改代码时安装内核": "코드를 고칠 때 에이전트 설치",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "코딩 에이전트는 이 기기에 설치하는 CLI입니다. 앱은 탐지와 실행만 하고, 설치는 사용자 터미널에서 합니다. 외부 에이전트가 없으면 pi를 먼저 설치합니다. 아래 명령을 실행한 뒤 앱으로 돌아옵니다. 에이전트 허브의 설치 페이지에 각 에이전트 안내가 있습니다. 탐지되면 시작 화면에서 고를 수 있습니다. Claude Code, Codex, Gemini CLI, Qwen Code도 흔합니다.",
  "推荐的 pi 安装命令": "권장 pi 설치 명령",
  "进入会话之后": "세션을 연 다음",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "아래 입력창에서 메시지를 보냅니다. 도구 막대에서 에이전트와 모델을 바꿉니다. ⌘K는 명령 팔레트, ⌘,는 설정, ⌘D는 대시보드, ⌘B는 파일, ⌘`는 내장 터미널입니다. 대시보드에서 세션과 로컬 상태를 봅니다. 노트와 지식 베이스는 이 기기에 남으며 토론에서 인용할 수 있습니다.",
  "先配置自己的套餐，用直连模型开始对话":
    "먼저 자신의 제공업체를 설정한 뒤 직접 모델로 대화를 시작하세요.",
  "配置套餐": "제공업체 설정",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "공개 워크플로는 AWF 마켓에서 로그인 없이 둘러보고 가져올 수 있습니다. 등록 후에는 자신의 초안으로 복제할 수 있습니다.",
  "打开市场": "마켓 열기",
  "复制命令": "명령 복사",
  "我已安装，重新检测": "설치했습니다, 다시 감지",
  "稍后再说": "나중에",
};

const JA: Record<string, string> = {
  "使用帮助": "使い方",
  "了解如何开始会话、配置套餐、获取工作流和安装内核。":
    "セッションの開始、自分のプロバイダー設定、ワークフローの取得、エージェントのインストールを説明します。",
  "关闭使用帮助": "使い方を閉じる",
  "目录": "目次",
  "打开使用帮助": "使い方を開く",
  "欢迎页与命令面板": "開始画面とコマンドパレット",
  "应用做什么": "このアプリの役割",
  "VAS 是本机上的智能体工作台。先选定项目目录，再用已安装的编码内核开会话，或只用直连模型对话，或运行一条工作流。设置、AWF 市场和驾驶舱都从这里进入。":
    "VAS はローカルのエージェント作業台です。プロジェクトディレクトリを選び、インストール済みのコーディングエージェントでセッションを開くか、直結モデルだけで会話するか、ワークフローを実行します。設定、AWF マーケット、ダッシュボードはここから開きます。",
  "开始一次会话": "開始画面からセッションを開く",
  "在欢迎页选择项目目录；没有最近项目时点「浏览…」。在「会话」中选择内核和模型，再点「开始会话」。在「工作流」中选择已启用的项目或全局工作流，任务描述可留空，然后点「启动工作流」。已有历史时，上方「继续」可恢复最近会话或归档记录。":
    "開始画面でプロジェクトディレクトリを選びます。最近の項目がなければ参照…を押します。セッションでエージェントとモデルを選び、セッションを開始を押します。ワークフローでは有効なプロジェクトまたはグローバルのワークフローを選び、タスク説明は空のままで、ワークフローを実行を押します。履歴があれば、上の続行で最近のセッションまたはアーカイブを戻します。",
  "没有命令行内核时": "CLI エージェントがないとき",
  "未安装 pi、Claude Code 等命令行程序时，应用仍有两项内置能力。直连模型不启动命令行，只调用你启用的套餐接口，适合纯对话，不能改文件或执行命令。工作流引擎随应用附带，用来跑 YAML；库里没有工作流时没有步骤可执行。":
    "pi や Claude Code などの CLI がなくても、組み込み機能が二つあります。直結モデルは CLI を起動せず、有効なプロバイダーだけを呼びます。会話専用で、ファイル変更やコマンド実行はできません。ワークフローエンジンはアプリに同梱され YAML を実行します。ライブラリにワークフローがなければ実行するステップはありません。",
  "配置自己的套餐": "自分のプロバイダーを設定する",
  "打开设置中的「模型与套餐」。内置模板只预填名称和接口地址，API Key 与模型 id 由你填写；也可以不选模板、完全自填。启用并保存后，直连模型以及需要模型的工作流步骤才会调用该套餐。Key 只保存在本机。":
    "設定のモデルとプロバイダーを開きます。組み込みテンプレートは名前とベース URL だけを入れます。API キーとモデル id は自分で記入します。テンプレートを使わず全項目を自分で埋めることもできます。有効にして保存したあと、直結モデルとモデルが必要なワークフロー手順がそのプロバイダーを呼べます。キーはこのマシンだけに保存されます。",
  "获取工作流": "ワークフローを入手する",
  "工作流来自当前项目的 .vca/workflows，以及本机全局库。用命令面板打开「工作流」或「AWF 市场」。公开模板和共享工作流可以不登录就浏览并导入到本地。要注册账户、把模板克隆到自己的草稿，或查看未公开内容时，在市场页用邮箱和密码注册或登录，密码至少 6 位。平台地址在设置的 AWF API Base，默认是 https://awf.seedwill.com。":
    "ワークフローは現在のプロジェクトの .vca/workflows と、このマシンのグローバルライブラリにあります。コマンドパレットからワークフローまたは AWF マーケットを開きます。公開テンプレートと共有ワークフローはログインなしで閲覧し、ローカルへ取り込めます。アカウント登録、テンプレートを自分の下書きへ複製、非公開内容の表示には、マーケットでメールと 6 文字以上のパスワードで登録またはログインします。アドレスは設定の AWF API Base で、既定は https://awf.seedwill.com です。",
  "需要改代码时安装内核": "コードを変えるときにエージェントを入れる",
  "编码内核是你在本机安装的命令行程序。应用负责探测和启动，安装在你自己的终端完成。还没有任何外部内核时，优先安装 pi：在终端执行下面的命令，然后回到应用。内核中心的安装页列出各内核的安装说明。装好后重新探测，即可在欢迎页选中。也常见的还有 Claude Code、Codex、Gemini CLI 和 Qwen Code。":
    "コーディングエージェントは、このマシンに自分で入れる CLI です。アプリは検出と起動を担当し、インストールは自分のターミナルで行います。外部エージェントが一つもないときは、まず pi を入れます。下のコマンドを実行してからアプリに戻ります。エージェントセンターのインストールページに各エージェントの手順があります。検出されれば開始画面で選べます。Claude Code、Codex、Gemini CLI、Qwen Code も一般的です。",
  "推荐的 pi 安装命令": "推奨する pi のインストールコマンド",
  "进入会话之后": "セッションを開いたあと",
  "在底部输入框发送消息，工具栏可以切换内核和模型。⌘K 打开命令面板，⌘, 打开设置，⌘D 打开驾驶舱，⌘B 打开文件面板，⌘` 打开内置终端。驾驶舱查看会话与本机状态。笔记和知识库保存在本机，讨论时可以引用。":
    "下の入力欄からメッセージを送り、ツールバーでエージェントとモデルを切り替えます。⌘K でコマンドパレット、⌘, で設定、⌘D でダッシュボード、⌘B でファイル、⌘` で内蔵ターミナルを開きます。ダッシュボードではセッションとローカル状態を見ます。ノートとナレッジベースはこのマシンに残り、相談時に参照できます。",
  "先配置自己的套餐，用直连模型开始对话":
    "まず自分のプロバイダーを設定し、直結モデルで会話を始めてください。",
  "配置套餐": "プロバイダーを設定",
  "公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿":
    "公開ワークフローは AWF マーケットでログインなしに閲覧・取り込みできます。登録後は自分の下書きへ複製できます。",
  "打开市场": "マーケットを開く",
  "复制命令": "コマンドをコピー",
  "我已安装，重新检测": "インストール済み、再検出",
  "稍后再说": "あとで",
};

function assertSameKeys(name: string, dict: Record<string, string>): void {
  const enKeys = Object.keys(EN).sort();
  const keys = Object.keys(dict).sort();
  if (enKeys.length !== keys.length || enKeys.some((k, i) => k !== keys[i])) {
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in EN));
    throw new Error(`i18n-help ${name} key mismatch; missing=${missing.join("|")} extra=${extra.join("|")}`);
  }
}

assertSameKeys("zh-TW", ZH_TW);
assertSameKeys("fr", FR);
assertSameKeys("de", DE);
assertSameKeys("es", ES);
assertSameKeys("ko", KO);
assertSameKeys("ja", JA);

export const helpTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: EN,
  "zh-TW": ZH_TW,
  fr: FR,
  de: DE,
  es: ES,
  ko: KO,
  ja: JA,
};
