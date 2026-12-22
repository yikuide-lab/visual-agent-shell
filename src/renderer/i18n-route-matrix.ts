/**
 * 节点配置路由矩阵 / 显式保存 / AI 建领域 文案。
 * 键为简体中文源文案；须 7 套翻译语言键集与 en 一致（zh-CN 为源语言直通）。
 * 不从 ./i18n 导入类型，避免与 ALL_DICTIONARIES 循环初始化。
 */
type RouteMatrixLang = "en" | "zh-TW" | "fr" | "de" | "es" | "ko" | "ja";

export const routeMatrixTranslations: Partial<Record<RouteMatrixLang, Record<string, string>>> = {
  en: {
    "领域 → 难度 → 角色 → 模型": "Domain → difficulty → role → model",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "Rows are roles, columns are difficulties; each cell holds ordered models for that key. Edits stay in the draft until you click Save workflow settings.",
    "AI 建立领域": "AI create domain",
    "为已有领域补绑定": "Fill bindings for existing domain",
    "高级：添加空白绑定": "Advanced: add blank binding",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "No route bindings yet. Use “AI create domain” to generate a domain, roles, and suggested bindings in one sentence.",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "This domain has no roles yet; use “AI create domain” to add some.",
    "编辑模型绑定": "Edit model binding",
    "有未保存的工作流设置": "Unsaved workflow settings",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "Changes are draft-only; runs still use on-disk settings. Saving applies to new sessions.",
    "丢弃改动": "Discard changes",
    "有未保存的节点配置改动": "Unsaved node settings changes",
    "有未保存改动，确定重新加载并丢弃？": "Discard unsaved changes and reload?",
    "已丢弃未保存改动。": "Discarded unsaved changes.",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "Discarded the unsaved workflow settings draft. Local catalog entries from “AI create domain” are not rolled back.",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Describe the scenario in one sentence to generate a domain, roles, and optional model bindings. Confirm writes the local catalog and draft; you can still edit the matrix before saving.",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Describe the scenario in one sentence. Rules first draft a domain, roles, and optional model suggestions (editable). Confirm writes the local catalog and draft; you can still edit the matrix before saving.",
    "描述你的工作场景（一句话即可）": "Describe your work scenario (one sentence)",
    "例如：法律合同审查与条款比对": "e.g. Legal contract review and clause comparison",
    "同时建议模型绑定": "Also suggest model bindings",
    "生成预览": "Generate preview",
    "应用进草稿": "Apply to draft",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "Wrote the local catalog and draft bindings; save workflow settings to persist.",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "Wrote the local catalog and draft bindings; save workflow settings to persist. Discarding the draft does not roll back the local catalog.",
    "角色（可编辑）": "Roles (editable)",
    "领域 id": "Domain id",
    "领域名称": "Domain title",
    "请填写领域 id 与名称": "Enter domain id and title",
    "请至少保留一个角色": "Keep at least one role",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "Invalid domain id (must start with a lowercase letter; only letters, digits, _ and -)",
    "角色 id 格式无效": "Invalid role id",
    "角色 id 重复": "Duplicate role id",
    "角色名称不能为空": "Role title cannot be empty",
    "写入本机目录失败": "Failed to write the local catalog",
    "添加角色": "Add role",
    "新角色": "New role",
    "角色 id": "Role id",
    "角色名称": "Role title",
    "无可用套餐，已跳过模型建议": "No plans available; skipped model suggestions",
  },
  "zh-TW": {
    "领域 → 难度 → 角色 → 模型": "領域 → 難度 → 角色 → 模型",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "列是角色，欄是難度；格內為該主鍵綁定的有序模型。改動寫入草稿，需點「儲存工作流設定」才會生效。",
    "AI 建立领域": "AI 建立領域",
    "为已有领域补绑定": "為既有領域補綁定",
    "高级：添加空白绑定": "進階：新增空白綁定",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "尚無路由綁定。可用「AI 建立領域」一句話產生領域、角色與建議綁定。",
    "该领域暂无角色；可用「AI 建立领域」补充。": "該領域暫無角色；可用「AI 建立領域」補充。",
    "编辑模型绑定": "編輯模型綁定",
    "有未保存的工作流设置": "有未儲存的工作流設定",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "改動僅在草稿中，執行仍用磁碟上的設定。儲存後對新工作階段生效。",
    "丢弃改动": "捨棄改動",
    "有未保存的节点配置改动": "有未儲存的節點設定改動",
    "有未保存改动，确定重新加载并丢弃？": "有未儲存變更，確定重新載入並捨棄？",
    "已丢弃未保存改动。": "已捨棄未儲存改動。",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "用一句話描述場景；產生領域、角色與可選模型綁定。確認後寫入本機目錄與草稿，仍可繼續改矩陣再儲存。",
    "描述你的工作场景（一句话即可）": "描述你的工作場景（一句話即可）",
    "例如：法律合同审查与条款比对": "例如：法律合同審查與條款比對",
    "同时建议模型绑定": "同時建議模型綁定",
    "生成预览": "產生預覽",
    "应用进草稿": "套用到草稿",
    "已写入本机目录与草稿绑定；请保存工作流设置。": "已寫入本機目錄與草稿綁定；請儲存工作流設定。",
    "角色（可编辑）": "角色（可編輯）",
    "领域 id": "領域 id",
    "领域名称": "領域名稱",
    "请填写领域 id 与名称": "請填寫領域 id 與名稱",
    "请至少保留一个角色": "請至少保留一個角色",
    "添加角色": "新增角色",
    "新角色": "新角色",
    "角色 id": "角色 id",
    "角色名称": "角色名稱",
    "无可用套餐，已跳过模型建议": "無可用方案，已跳過模型建議",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "已捨棄未儲存的工作流設定草稿。若曾用「AI 建立領域」寫入本機目錄，目錄條目不會回滾。",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "用一句話描述場景；先由規則產生領域、角色與可選模型建議（可改）。確認後寫入本機目錄與草稿，仍可繼續改矩陣再儲存。",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "已寫入本機目錄與草稿綁定；請儲存工作流設定。本機目錄不會因捨棄草稿而回滾。",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "領域 id 格式無效（小寫字母開頭，僅字母數字與 _-）",
    "角色 id 格式无效": "角色 id 格式無效",
    "角色 id 重复": "角色 id 重複",
    "角色名称不能为空": "角色名稱不能為空",
    "写入本机目录失败": "寫入本機目錄失敗",
  },
  fr: {
    "领域 → 难度 → 角色 → 模型": "Domaine → difficulté → rôle → modèle",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "Lignes = rôles, colonnes = difficultés ; chaque cellule contient les modèles ordonnés. Les modifications restent en brouillon jusqu'à Enregistrer.",
    "AI 建立领域": "Créer un domaine (IA)",
    "为已有领域补绑定": "Compléter les liaisons d'un domaine existant",
    "高级：添加空白绑定": "Avancé : ajouter une liaison vide",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "Aucune liaison de route. Utilisez « Créer un domaine (IA) » pour générer domaine, rôles et suggestions.",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "Ce domaine n'a pas encore de rôles ; utilisez « Créer un domaine (IA) ».",
    "编辑模型绑定": "Modifier la liaison de modèle",
    "有未保存的工作流设置": "Réglages de flux non enregistrés",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "Modifications en brouillon seulement ; les exécutions utilisent encore le disque. L'enregistrement s'applique aux nouvelles sessions.",
    "丢弃改动": "Abandonner les modifications",
    "有未保存的节点配置改动": "Modifications de config nœud non enregistrées",
    "有未保存改动，确定重新加载并丢弃？": "Abandonner les modifications et recharger ?",
    "已丢弃未保存改动。": "Modifications non enregistrées abandonnées.",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Décrivez le scénario en une phrase pour générer domaine, rôles et liaisons optionnelles. La confirmation écrit le catalogue local et le brouillon.",
    "描述你的工作场景（一句话即可）": "Décrivez votre scénario (une phrase)",
    "例如：法律合同审查与条款比对": "ex. Revue de contrats juridiques et comparaison de clauses",
    "同时建议模型绑定": "Suggérer aussi des liaisons de modèles",
    "生成预览": "Générer l'aperçu",
    "应用进草稿": "Appliquer au brouillon",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "Catalogue local et liaisons brouillon écrits ; enregistrez les réglages du flux.",
    "角色（可编辑）": "Rôles (modifiables)",
    "领域 id": "Id du domaine",
    "领域名称": "Titre du domaine",
    "请填写领域 id 与名称": "Saisissez l'id et le titre du domaine",
    "请至少保留一个角色": "Conservez au moins un rôle",
    "添加角色": "Ajouter un rôle",
    "新角色": "Nouveau rôle",
    "角色 id": "Id du rôle",
    "角色名称": "Titre du rôle",
    "无可用套餐，已跳过模型建议": "Aucun forfait disponible ; suggestions de modèles ignorées",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "Brouillon des réglages de flux abandonné. Les entrées du catalogue local créées via « Créer un domaine (IA) » ne sont pas annulées.",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Décrivez le scénario en une phrase. Des règles génèrent d'abord domaine, rôles et suggestions de modèles (modifiables). La confirmation écrit le catalogue local et le brouillon.",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "Catalogue local et liaisons brouillon écrits ; enregistrez les réglages. Abandonner le brouillon ne restaure pas le catalogue local.",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "Id de domaine invalide (doit commencer par une minuscule ; lettres, chiffres, _ et - uniquement)",
    "角色 id 格式无效": "Id de rôle invalide",
    "角色 id 重复": "Id de rôle en double",
    "角色名称不能为空": "Le titre du rôle ne peut pas être vide",
    "写入本机目录失败": "Échec d'écriture du catalogue local",
  },
  de: {
    "领域 → 难度 → 角色 → 模型": "Domäne → Schwierigkeit → Rolle → Modell",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "Zeilen = Rollen, Spalten = Schwierigkeiten; jede Zelle hält geordnete Modelle. Änderungen bleiben Entwurf bis Speichern.",
    "AI 建立领域": "Domäne per KI anlegen",
    "为已有领域补绑定": "Bindungen für bestehende Domäne ergänzen",
    "高级：添加空白绑定": "Erweitert: leere Bindung hinzufügen",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "Noch keine Routenbindungen. Mit „Domäne per KI anlegen“ Domäne, Rollen und Vorschläge erzeugen.",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "Diese Domäne hat noch keine Rollen; nutzen Sie „Domäne per KI anlegen“.",
    "编辑模型绑定": "Modellbindung bearbeiten",
    "有未保存的工作流设置": "Ungespeicherte Workflow-Einstellungen",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "Änderungen nur im Entwurf; Läufe nutzen weiterhin die Datei. Speichern gilt für neue Sitzungen.",
    "丢弃改动": "Änderungen verwerfen",
    "有未保存的节点配置改动": "Ungespeicherte Knoteneinstellungen",
    "有未保存改动，确定重新加载并丢弃？": "Ungespeicherte Änderungen verwerfen und neu laden?",
    "已丢弃未保存改动。": "Ungespeicherte Änderungen verworfen.",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Szenario in einem Satz beschreiben; Domäne, Rollen und optionale Bindungen erzeugen. Bestätigen schreibt lokalen Katalog und Entwurf.",
    "描述你的工作场景（一句话即可）": "Arbeitsszenario beschreiben (ein Satz)",
    "例如：法律合同审查与条款比对": "z. B. Vertragsprüfung und Klauselvergleich",
    "同时建议模型绑定": "Auch Modellbindungen vorschlagen",
    "生成预览": "Vorschau erzeugen",
    "应用进草稿": "In Entwurf übernehmen",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "Lokaler Katalog und Entwurfsbindungen geschrieben; bitte Workflow-Einstellungen speichern.",
    "角色（可编辑）": "Rollen (bearbeitbar)",
    "领域 id": "Domänen-ID",
    "领域名称": "Domänentitel",
    "请填写领域 id 与名称": "Domänen-ID und Titel eingeben",
    "请至少保留一个角色": "Mindestens eine Rolle behalten",
    "添加角色": "Rolle hinzufügen",
    "新角色": "Neue Rolle",
    "角色 id": "Rollen-ID",
    "角色名称": "Rollentitel",
    "无可用套餐，已跳过模型建议": "Keine Tarife verfügbar; Modellvorschläge übersprungen",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "Ungespeicherten Workflow-Einstellungsentwurf verworfen. Lokale Katalogeinträge aus „Domäne per KI anlegen“ werden nicht zurückgerollt.",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Szenario in einem Satz beschreiben. Regeln erzeugen zuerst Domäne, Rollen und optionale Modellvorschläge (editierbar). Bestätigen schreibt lokalen Katalog und Entwurf.",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "Lokaler Katalog und Entwurfsbindungen geschrieben; bitte speichern. Entwurf verwerfen rollt den lokalen Katalog nicht zurück.",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "Ungültige Domänen-ID (muss mit Kleinbuchstaben beginnen; nur Buchstaben, Ziffern, _ und -)",
    "角色 id 格式无效": "Ungültige Rollen-ID",
    "角色 id 重复": "Doppelte Rollen-ID",
    "角色名称不能为空": "Rollentitel darf nicht leer sein",
    "写入本机目录失败": "Lokaler Katalog konnte nicht geschrieben werden",
  },
  es: {
    "领域 → 难度 → 角色 → 模型": "Dominio → dificultad → rol → modelo",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "Filas = roles, columnas = dificultades; cada celda tiene modelos ordenados. Los cambios quedan en borrador hasta Guardar.",
    "AI 建立领域": "Crear dominio con IA",
    "为已有领域补绑定": "Completar vínculos de un dominio existente",
    "高级：添加空白绑定": "Avanzado: añadir vínculo vacío",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "Aún no hay vínculos de ruta. Use «Crear dominio con IA» para generar dominio, roles y sugerencias.",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "Este dominio aún no tiene roles; use «Crear dominio con IA».",
    "编辑模型绑定": "Editar vínculo de modelo",
    "有未保存的工作流设置": "Ajustes de flujo sin guardar",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "Cambios solo en borrador; las ejecuciones usan el disco. Guardar aplica a nuevas sesiones.",
    "丢弃改动": "Descartar cambios",
    "有未保存的节点配置改动": "Cambios de configuración de nodo sin guardar",
    "有未保存改动，确定重新加载并丢弃？": "¿Descartar cambios sin guardar y recargar?",
    "已丢弃未保存改动。": "Cambios sin guardar descartados.",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Describa el escenario en una frase para generar dominio, roles y vínculos opcionales. Confirmar escribe el catálogo local y el borrador.",
    "描述你的工作场景（一句话即可）": "Describa su escenario de trabajo (una frase)",
    "例如：法律合同审查与条款比对": "p. ej. Revisión de contratos y comparación de cláusulas",
    "同时建议模型绑定": "También sugerir vínculos de modelo",
    "生成预览": "Generar vista previa",
    "应用进草稿": "Aplicar al borrador",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "Catálogo local y vínculos de borrador escritos; guarde la configuración del flujo.",
    "角色（可编辑）": "Roles (editables)",
    "领域 id": "Id del dominio",
    "领域名称": "Título del dominio",
    "请填写领域 id 与名称": "Indique id y título del dominio",
    "请至少保留一个角色": "Conserve al menos un rol",
    "添加角色": "Añadir rol",
    "新角色": "Nuevo rol",
    "角色 id": "Id del rol",
    "角色名称": "Título del rol",
    "无可用套餐，已跳过模型建议": "No hay planes disponibles; se omitieron sugerencias de modelo",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "Se descartó el borrador de ajustes del flujo. Las entradas del catálogo local de «Crear dominio con IA» no se revierten.",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "Describa el escenario en una frase. Las reglas generan primero dominio, roles y sugerencias de modelo (editables). Confirmar escribe el catálogo local y el borrador.",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "Catálogo local y vínculos de borrador escritos; guarde la configuración. Descartar el borrador no revierte el catálogo local.",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "Id de dominio no válido (debe empezar con minúscula; solo letras, dígitos, _ y -)",
    "角色 id 格式无效": "Id de rol no válido",
    "角色 id 重复": "Id de rol duplicado",
    "角色名称不能为空": "El título del rol no puede estar vacío",
    "写入本机目录失败": "Error al escribir el catálogo local",
  },
  ko: {
    "领域 → 难度 → 角色 → 模型": "도메인 → 난이도 → 역할 → 모델",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "행=역할, 열=난이도; 각 칸은 해당 키의 순서 있는 모델입니다. 변경은 초안이며 「워크플로 설정 저장」 후 적용됩니다.",
    "AI 建立领域": "AI로 도메인 만들기",
    "为已有领域补绑定": "기존 도메인 바인딩 보완",
    "高级：添加空白绑定": "고급: 빈 바인딩 추가",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "라우트 바인딩이 없습니다. 「AI로 도메인 만들기」로 도메인·역할·제안을 생성하세요.",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "이 도메인에 역할이 없습니다. 「AI로 도메인 만들기」로 추가하세요.",
    "编辑模型绑定": "모델 바인딩 편집",
    "有未保存的工作流设置": "저장되지 않은 워크플로 설정",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "변경은 초안에만 있고 실행은 디스크 설정을 씁니다. 저장 후 새 세션에 적용됩니다.",
    "丢弃改动": "변경 버리기",
    "有未保存的节点配置改动": "저장되지 않은 노드 설정 변경",
    "有未保存改动，确定重新加载并丢弃？": "저장하지 않은 변경을 버리고 다시 로드할까요?",
    "已丢弃未保存改动。": "저장하지 않은 변경을 버렸습니다.",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "한 문장으로 장면을 설명하면 도메인·역할·선택적 모델 바인딩을 생성합니다. 확인 시 로컬 카탈로그와 초안에 쓰고, 행렬을 더 고친 뒤 저장할 수 있습니다.",
    "描述你的工作场景（一句话即可）": "작업 장면을 한 문장으로 설명",
    "例如：法律合同审查与条款比对": "예: 법률 계약 검토 및 조항 비교",
    "同时建议模型绑定": "모델 바인딩도 제안",
    "生成预览": "미리보기 생성",
    "应用进草稿": "초안에 적용",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "로컬 카탈로그와 초안 바인딩을 썼습니다. 워크플로 설정을 저장하세요.",
    "角色（可编辑）": "역할(편집 가능)",
    "领域 id": "도메인 id",
    "领域名称": "도메인 이름",
    "请填写领域 id 与名称": "도메인 id와 이름을 입력하세요",
    "请至少保留一个角色": "역할을 하나 이상 남겨 두세요",
    "添加角色": "역할 추가",
    "新角色": "새 역할",
    "角色 id": "역할 id",
    "角色名称": "역할 이름",
    "无可用套餐，已跳过模型建议": "사용 가능한 플랜이 없어 모델 제안을 건너뜀",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "저장되지 않은 워크플로 설정 초안을 버렸습니다. 「AI로 도메인 만들기」로 쓴 로컬 카탈로그 항목은 롤백되지 않습니다.",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "한 문장으로 장면을 설명하세요. 규칙이 먼저 도메인·역할·선택적 모델 제안(수정 가능)을 만듭니다. 확인 시 로컬 카탈로그와 초안에 씁니다.",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "로컬 카탈로그와 초안 바인딩을 썼습니다. 설정을 저장하세요. 초안을 버려도 로컬 카탈로그는 롤백되지 않습니다.",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "도메인 id 형식이 잘못됨(소문자로 시작, 영문·숫자·_- 만 허용)",
    "角色 id 格式无效": "역할 id 형식이 잘못됨",
    "角色 id 重复": "역할 id 중복",
    "角色名称不能为空": "역할 이름은 비울 수 없음",
    "写入本机目录失败": "로컬 카탈로그 쓰기 실패",
  },
  ja: {
    "领域 → 难度 → 角色 → 模型": "領域 → 難易度 → ロール → モデル",
    "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。":
      "行はロール、列は難易度。各セルはキーに対応する順序付きモデルです。変更は下書きで、「ワークフロー設定を保存」後に反映されます。",
    "AI 建立领域": "AI で領域を作成",
    "为已有领域补绑定": "既存領域のバインドを補完",
    "高级：添加空白绑定": "上級: 空のバインドを追加",
    "尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。":
      "ルートバインドがありません。「AI で領域を作成」で領域・ロール・提案を生成できます。",
    "该领域暂无角色；可用「AI 建立领域」补充。":
      "この領域にロールがありません。「AI で領域を作成」で追加してください。",
    "编辑模型绑定": "モデルバインドを編集",
    "有未保存的工作流设置": "未保存のワークフロー設定",
    "改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。":
      "変更は下書きのみ。実行はディスク上の設定を使います。保存後に新しいセッションへ適用されます。",
    "丢弃改动": "変更を破棄",
    "有未保存的节点配置改动": "未保存のノード設定の変更",
    "有未保存改动，确定重新加载并丢弃？": "未保存の変更を破棄して再読み込みしますか？",
    "已丢弃未保存改动。": "未保存の変更を破棄しました。",
    "用一句话描述场景；生成领域、角色与可选模型绑定。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "一文で場面を説明し、領域・ロール・任意のモデルバインドを生成します。確認でローカルカタログと下書きに書き、行列を編集してから保存できます。",
    "描述你的工作场景（一句话即可）": "作業場面を一文で説明",
    "例如：法律合同审查与条款比对": "例: 法律契約の審査と条項比較",
    "同时建议模型绑定": "モデルバインドも提案",
    "生成预览": "プレビューを生成",
    "应用进草稿": "下書きに適用",
    "已写入本机目录与草稿绑定；请保存工作流设置。":
      "ローカルカタログと下書きバインドを書きました。ワークフロー設定を保存してください。",
    "角色（可编辑）": "ロール（編集可）",
    "领域 id": "領域 id",
    "领域名称": "領域名",
    "请填写领域 id 与名称": "領域 id と名前を入力してください",
    "请至少保留一个角色": "ロールを少なくとも 1 つ残してください",
    "添加角色": "ロールを追加",
    "新角色": "新しいロール",
    "角色 id": "ロール id",
    "角色名称": "ロール名",
    "无可用套餐，已跳过模型建议": "利用可能なプランがなく、モデル提案をスキップしました",
    "已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。":
      "未保存のワークフロー設定下書きを破棄しました。「AI で領域を作成」で書いたローカルカタログ項目はロールバックされません。",
    "用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。":
      "一文で場面を説明します。まずルールが領域・ロール・任意のモデル提案（編集可）を作ります。確認でローカルカタログと下書きに書き込みます。",
    "已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。":
      "ローカルカタログと下書きバインドを書きました。設定を保存してください。下書き破棄ではローカルカタログは戻りません。",
    "领域 id 格式无效（小写字母开头，仅字母数字与 _-）":
      "領域 id が無効です（小文字で開始、英数字と _- のみ）",
    "角色 id 格式无效": "ロール id が無効です",
    "角色 id 重复": "ロール id が重複しています",
    "角色名称不能为空": "ロール名を空にできません",
    "写入本机目录失败": "ローカルカタログの書き込みに失敗しました",
  },
};
