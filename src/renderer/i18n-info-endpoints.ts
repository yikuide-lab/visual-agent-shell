import type { Language } from "./i18n";

/** 设置 → 能力 → MCP 内的信息接口文案。键为简体中文源。 */
export const infoEndpointTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: {
    "信息接口": "Information endpoints",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "Web search and fetch use a DeepSeek-compatible API. The main process sends requests with Bearer auth. API keys stay in local settings only.",
    "DeepSeek 搜索": "DeepSeek search",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "Search the web by query and return titles, links, summaries, and optional page text.",
    "DeepSeek 抓取": "DeepSeek fetch",
    "抓取单个网页，返回标题与 Markdown 正文。": "Fetch one page and return its title plus Markdown content.",
    "自定义同形接口": "Custom endpoints of the same shape",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "Name, base URL, API key, and type search or fetch. The path is fixed to /v1/tools/search or /v1/tools/fetch under the base URL.",
    "搜索（search）": "Search",
    "抓取（fetch）": "Fetch",
    "添加信息接口": "Add information endpoint",
    "删除此信息接口": "Remove this information endpoint",
    "同名信息接口已存在": "An information endpoint with this name already exists",
    "名称须为 1～80 个字符": "Name must be 1–80 characters",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "Information endpoint URLs must be http/https, without user info, passwords, or path traversal",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "Web search and fetch are sent by the main process. Only an API key is required. API keys stay in local settings only.",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "Fixed priority: search uses the first enabled provider with a key among DeepSeek, Brave, Tavily, and Firecrawl. Fetch follows DeepSeek, Firecrawl, then Tavily. Providers are not called in parallel.",
    "首选搜索": "Preferred search",
    "首选抓取": "Preferred fetch",
    "自动（固定优先级）": "Automatic (fixed priority)",
    "Brave 网页搜索": "Brave web search",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "Web search. The request is GET with the X-Subscription-Token header. The official API has no separate page fetch. Only an API key is required.",
    "Firecrawl 搜索与抓取": "Firecrawl search and scrape",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "Search is POST /v2/search and scrape is POST /v2/scrape, with Bearer auth. Only an API key is required.",
    "Tavily 搜索与提取": "Tavily search and extract",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "Search is POST /search and extract is POST /extract, with Bearer auth. Only an API key is required.",
    "DeepSeek 搜索与抓取": "DeepSeek search and fetch",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "Search is POST /v1/tools/search and fetch is POST /v1/tools/fetch, with Bearer auth. Only an API key is required.",
  },
  "zh-TW": {
    "信息接口": "資訊介面",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "網頁搜尋與抓取使用 DeepSeek 相容介面。請求由主程序送出，並使用 Bearer 驗證。API Key 只保存在本機設定。",
    "DeepSeek 搜索": "DeepSeek 搜尋",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "依 query 搜尋網頁，回傳標題、連結、摘要與可選正文。",
    "DeepSeek 抓取": "DeepSeek 抓取",
    "抓取单个网页，返回标题与 Markdown 正文。": "抓取單一網頁，回傳標題與 Markdown 正文。",
    "自定义同形接口": "自訂同形介面",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "名稱、Base URL、API Key，類型為搜尋或抓取。路徑固定為 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。",
    "搜索（search）": "搜尋（search）",
    "抓取（fetch）": "抓取（fetch）",
    "添加信息接口": "新增資訊介面",
    "删除此信息接口": "刪除此資訊介面",
    "同名信息接口已存在": "已有同名資訊介面",
    "名称须为 1～80 个字符": "名稱須為 1～80 個字元",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "資訊介面網址僅允許 http/https，且不能帶使用者名稱、密碼或路徑跳轉",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "網頁搜尋與抓取由主程序送出。只需填寫 API Key。API Key 只保存在本機設定。",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "固定優先順序：搜尋依 DeepSeek、Brave、Tavily、Firecrawl 使用第一個已啟用且已填 Key 的提供方；抓取依 DeepSeek、Firecrawl、Tavily。不會同時請求多家。",
    "首选搜索": "首選搜尋",
    "首选抓取": "首選抓取",
    "自动（固定优先级）": "自動（固定優先順序）",
    "Brave 网页搜索": "Brave 網頁搜尋",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "網頁搜尋。請求為 GET，驗證標頭是 X-Subscription-Token。官方介面不提供單獨的網頁抓取。只需填寫 API Key。",
    "Firecrawl 搜索与抓取": "Firecrawl 搜尋與抓取",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "搜尋為 POST /v2/search，抓取為 POST /v2/scrape，驗證為 Bearer。只需填寫 API Key。",
    "Tavily 搜索与提取": "Tavily 搜尋與擷取",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "搜尋為 POST /search，擷取為 POST /extract，驗證為 Bearer。只需填寫 API Key。",
    "DeepSeek 搜索与抓取": "DeepSeek 搜尋與抓取",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "搜尋為 POST /v1/tools/search，抓取為 POST /v1/tools/fetch，驗證為 Bearer。只需填寫 API Key。",
  },
  fr: {
    "信息接口": "Points d'accès d'information",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "La recherche et la récupération web passent par une API compatible DeepSeek. Le processus principal envoie les requêtes avec une authentification Bearer. Les clés API restent uniquement dans les réglages locaux.",
    "DeepSeek 搜索": "Recherche DeepSeek",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "Recherche le web par requête et renvoie titres, liens, résumés et texte de page facultatif.",
    "DeepSeek 抓取": "Récupération DeepSeek",
    "抓取单个网页，返回标题与 Markdown 正文。": "Récupère une page et renvoie son titre ainsi que le contenu Markdown.",
    "自定义同形接口": "Points d'accès personnalisés de même forme",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "Nom, URL de base, clé API, et type recherche ou récupération. Le chemin est fixé à /v1/tools/search ou /v1/tools/fetch sous l'URL de base.",
    "搜索（search）": "Recherche",
    "抓取（fetch）": "Récupération",
    "添加信息接口": "Ajouter un point d'accès",
    "删除此信息接口": "Supprimer ce point d'accès",
    "同名信息接口已存在": "Un point d'accès portant ce nom existe déjà",
    "名称须为 1～80 个字符": "Le nom doit comporter de 1 à 80 caractères",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "L'URL doit être en http/https, sans identifiant, mot de passe ni traversée de chemin",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "La recherche et la récupération web sont envoyées par le processus principal. Seule la clé API est requise. Les clés API restent uniquement dans les réglages locaux.",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "Priorité fixe : la recherche utilise le premier fournisseur activé avec une clé parmi DeepSeek, Brave, Tavily et Firecrawl. La récupération suit DeepSeek, Firecrawl, puis Tavily. Les fournisseurs ne sont pas appelés en parallèle.",
    "首选搜索": "Recherche préférée",
    "首选抓取": "Récupération préférée",
    "自动（固定优先级）": "Automatique (priorité fixe)",
    "Brave 网页搜索": "Recherche web Brave",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "Recherche web. La requête est GET avec l'en-tête X-Subscription-Token. L'API officielle ne propose pas de récupération de page séparée. Seule la clé API est requise.",
    "Firecrawl 搜索与抓取": "Recherche et récupération Firecrawl",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "La recherche est POST /v2/search et la récupération POST /v2/scrape, avec authentification Bearer. Seule la clé API est requise.",
    "Tavily 搜索与提取": "Recherche et extraction Tavily",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "La recherche est POST /search et l'extraction POST /extract, avec authentification Bearer. Seule la clé API est requise.",
    "DeepSeek 搜索与抓取": "Recherche et récupération DeepSeek",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "La recherche est POST /v1/tools/search et la récupération POST /v1/tools/fetch, avec authentification Bearer. Seule la clé API est requise.",
  },
  de: {
    "信息接口": "Informationsendpunkte",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "Websuche und Abruf nutzen eine DeepSeek-kompatible API. Der Hauptprozess sendet Anfragen mit Bearer-Authentifizierung. API-Schlüssel bleiben nur in den lokalen Einstellungen.",
    "DeepSeek 搜索": "DeepSeek-Suche",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "Durchsucht das Web per Query und liefert Titel, Links, Zusammenfassungen und optionalen Seitentext.",
    "DeepSeek 抓取": "DeepSeek-Abruf",
    "抓取单个网页，返回标题与 Markdown 正文。": "Ruft eine Seite ab und liefert Titel sowie Markdown-Inhalt.",
    "自定义同形接口": "Eigene Endpunkte gleicher Form",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "Name, Basis-URL, API-Schlüssel und Typ Suche oder Abruf. Der Pfad ist fest /v1/tools/search oder /v1/tools/fetch unter der Basis-URL.",
    "搜索（search）": "Suche",
    "抓取（fetch）": "Abruf",
    "添加信息接口": "Informationsendpunkt hinzufügen",
    "删除此信息接口": "Diesen Informationsendpunkt entfernen",
    "同名信息接口已存在": "Ein Informationsendpunkt mit diesem Namen existiert bereits",
    "名称须为 1～80 个字符": "Der Name muss 1–80 Zeichen lang sein",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "Die Adresse muss http/https sein, ohne Benutzername, Passwort oder Pfadwechsel",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "Websuche und Abruf sendet der Hauptprozess. Nur ein API-Schlüssel ist nötig. API-Schlüssel bleiben nur in den lokalen Einstellungen.",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "Feste Priorität: Die Suche nutzt den ersten aktivierten Anbieter mit Schlüssel in der Reihenfolge DeepSeek, Brave, Tavily, Firecrawl. Der Abruf folgt DeepSeek, Firecrawl, dann Tavily. Anbieter werden nicht parallel aufgerufen.",
    "首选搜索": "Bevorzugte Suche",
    "首选抓取": "Bevorzugter Abruf",
    "自动（固定优先级）": "Automatisch (feste Priorität)",
    "Brave 网页搜索": "Brave-Websuche",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "Websuche. Die Anfrage ist GET mit dem Header X-Subscription-Token. Die offizielle API hat keinen separaten Seitenabruf. Nur ein API-Schlüssel ist nötig.",
    "Firecrawl 搜索与抓取": "Firecrawl-Suche und Abruf",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "Suche ist POST /v2/search, Abruf ist POST /v2/scrape, mit Bearer-Authentifizierung. Nur ein API-Schlüssel ist nötig.",
    "Tavily 搜索与提取": "Tavily-Suche und Extraktion",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "Suche ist POST /search, Extraktion ist POST /extract, mit Bearer-Authentifizierung. Nur ein API-Schlüssel ist nötig.",
    "DeepSeek 搜索与抓取": "DeepSeek-Suche und Abruf",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "Suche ist POST /v1/tools/search, Abruf ist POST /v1/tools/fetch, mit Bearer-Authentifizierung. Nur ein API-Schlüssel ist nötig.",
  },
  es: {
    "信息接口": "Interfaces de información",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "La búsqueda y la captura web usan una API compatible con DeepSeek. El proceso principal envía las peticiones con autenticación Bearer. La clave API solo se guarda en los ajustes locales.",
    "DeepSeek 搜索": "Búsqueda de DeepSeek",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "Busca en la web por consulta y devuelve títulos, enlaces, resúmenes y texto opcional.",
    "DeepSeek 抓取": "Captura de DeepSeek",
    "抓取单个网页，返回标题与 Markdown 正文。": "Captura una página y devuelve el título y el contenido Markdown.",
    "自定义同形接口": "Interfaces personalizadas de la misma forma",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "Nombre, URL base, clave API y tipo búsqueda o captura. La ruta queda fija en /v1/tools/search o /v1/tools/fetch bajo la URL base.",
    "搜索（search）": "Búsqueda",
    "抓取（fetch）": "Captura",
    "添加信息接口": "Añadir interfaz de información",
    "删除此信息接口": "Quitar esta interfaz de información",
    "同名信息接口已存在": "Ya existe una interfaz de información con este nombre",
    "名称须为 1～80 个字符": "El nombre debe tener de 1 a 80 caracteres",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "La dirección debe ser http/https, sin usuario, contraseña ni salto de ruta",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "La búsqueda y la captura web las envía el proceso principal. Solo hace falta la clave API. La clave API solo se guarda en los ajustes locales.",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "Prioridad fija: la búsqueda usa el primer proveedor activado con clave entre DeepSeek, Brave, Tavily y Firecrawl. La captura sigue DeepSeek, Firecrawl y luego Tavily. No se llama a varios proveedores a la vez.",
    "首选搜索": "Búsqueda preferida",
    "首选抓取": "Captura preferida",
    "自动（固定优先级）": "Automático (prioridad fija)",
    "Brave 网页搜索": "Búsqueda web de Brave",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "Búsqueda web. La petición es GET con el encabezado X-Subscription-Token. La API oficial no ofrece una captura de página aparte. Solo hace falta la clave API.",
    "Firecrawl 搜索与抓取": "Búsqueda y captura de Firecrawl",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "La búsqueda es POST /v2/search y la captura POST /v2/scrape, con autenticación Bearer. Solo hace falta la clave API.",
    "Tavily 搜索与提取": "Búsqueda y extracción de Tavily",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "La búsqueda es POST /search y la extracción POST /extract, con autenticación Bearer. Solo hace falta la clave API.",
    "DeepSeek 搜索与抓取": "Búsqueda y captura de DeepSeek",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "La búsqueda es POST /v1/tools/search y la captura POST /v1/tools/fetch, con autenticación Bearer. Solo hace falta la clave API.",
  },
  ko: {
    "信息接口": "정보 인터페이스",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "웹 검색과 가져오기는 DeepSeek 호환 API를 사용합니다. 요청은 메인 프로세스가 Bearer 인증으로 보냅니다. API 키는 로컬 설정에만 저장됩니다.",
    "DeepSeek 搜索": "DeepSeek 검색",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "query로 웹을 검색하고 제목, 링크, 요약, 선택적 본문을 반환합니다.",
    "DeepSeek 抓取": "DeepSeek 가져오기",
    "抓取单个网页，返回标题与 Markdown 正文。": "웹 페이지 하나를 가져와 제목과 Markdown 본문을 반환합니다.",
    "自定义同形接口": "같은 형태의 사용자 지정 인터페이스",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "이름, Base URL, API 키, 검색 또는 가져오기 유형. 경로는 Base URL 아래 /v1/tools/search 또는 /v1/tools/fetch로 고정됩니다.",
    "搜索（search）": "검색",
    "抓取（fetch）": "가져오기",
    "添加信息接口": "정보 인터페이스 추가",
    "删除此信息接口": "이 정보 인터페이스 삭제",
    "同名信息接口已存在": "같은 이름의 정보 인터페이스가 이미 있습니다",
    "名称须为 1～80 个字符": "이름은 1~80자여야 합니다",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "주소는 http/https만 허용되며 사용자 이름, 비밀번호, 경로 탈출을 포함할 수 없습니다",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "웹 검색과 가져오기는 메인 프로세스가 보냅니다. API 키만 입력하면 됩니다. API 키는 로컬 설정에만 저장됩니다.",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "고정 우선순위: 검색은 DeepSeek, Brave, Tavily, Firecrawl 중 키가 있는 첫 활성 제공자를 사용합니다. 가져오기는 DeepSeek, Firecrawl, Tavily 순서입니다. 여러 제공자를 동시에 호출하지 않습니다.",
    "首选搜索": "선호 검색",
    "首选抓取": "선호 가져오기",
    "自动（固定优先级）": "자동 (고정 우선순위)",
    "Brave 网页搜索": "Brave 웹 검색",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "웹 검색입니다. 요청은 GET이며 헤더는 X-Subscription-Token입니다. 공식 API에는 별도의 페이지 가져오기가 없습니다. API 키만 입력하면 됩니다.",
    "Firecrawl 搜索与抓取": "Firecrawl 검색과 가져오기",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "검색은 POST /v2/search, 가져오기는 POST /v2/scrape, 인증은 Bearer입니다. API 키만 입력하면 됩니다.",
    "Tavily 搜索与提取": "Tavily 검색과 추출",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "검색은 POST /search, 추출은 POST /extract, 인증은 Bearer입니다. API 키만 입력하면 됩니다.",
    "DeepSeek 搜索与抓取": "DeepSeek 검색과 가져오기",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "검색은 POST /v1/tools/search, 가져오기는 POST /v1/tools/fetch, 인증은 Bearer입니다. API 키만 입력하면 됩니다.",
  },
  ja: {
    "信息接口": "情報インターフェース",
    "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。":
      "ウェブ検索と取得は DeepSeek 互換 API を使います。リクエストはメインプロセスが Bearer 認証で送ります。API キーはローカル設定にのみ保存されます。",
    "DeepSeek 搜索": "DeepSeek 検索",
    "按 query 搜索网页，返回标题、链接、摘要与可选正文。":
      "query でウェブを検索し、タイトル、リンク、要約、任意の本文を返します。",
    "DeepSeek 抓取": "DeepSeek 取得",
    "抓取单个网页，返回标题与 Markdown 正文。": "1 ページを取得し、タイトルと Markdown 本文を返します。",
    "自定义同形接口": "同じ形のカスタムインターフェース",
    "名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。":
      "名前、Base URL、API キー、検索または取得。パスは Base URL 配下の /v1/tools/search または /v1/tools/fetch に固定されます。",
    "搜索（search）": "検索",
    "抓取（fetch）": "取得",
    "添加信息接口": "情報インターフェースを追加",
    "删除此信息接口": "この情報インターフェースを削除",
    "同名信息接口已存在": "同じ名前の情報インターフェースが既にあります",
    "名称须为 1～80 个字符": "名前は 1〜80 文字にしてください",
    "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转":
      "アドレスは http/https のみで、ユーザー名、パスワード、パスの脱出は使えません",
    "网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。":
      "ウェブ検索と取得はメインプロセスが送ります。API キーだけ入力します。API キーはローカル設定にのみ保存されます。",
    "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。":
      "固定優先順：検索は DeepSeek、Brave、Tavily、Firecrawl のうち、有効でキーがある最初の提供元だけを使います。取得は DeepSeek、Firecrawl、Tavily の順です。複数社へ同時には送りません。",
    "首选搜索": "優先する検索",
    "首选抓取": "優先する取得",
    "自动（固定优先级）": "自動（固定優先順）",
    "Brave 网页搜索": "Brave ウェブ検索",
    "网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。":
      "ウェブ検索です。リクエストは GET で、ヘッダーは X-Subscription-Token です。公式 API に単独のページ取得はありません。API キーだけ入力します。",
    "Firecrawl 搜索与抓取": "Firecrawl 検索と取得",
    "搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。":
      "検索は POST /v2/search、取得は POST /v2/scrape、認証は Bearer です。API キーだけ入力します。",
    "Tavily 搜索与提取": "Tavily 検索と抽出",
    "搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。":
      "検索は POST /search、抽出は POST /extract、認証は Bearer です。API キーだけ入力します。",
    "DeepSeek 搜索与抓取": "DeepSeek 検索と取得",
    "搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。":
      "検索は POST /v1/tools/search、取得は POST /v1/tools/fetch、認証は Bearer です。API キーだけ入力します。",
  },
};
