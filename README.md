# Kenrule: ערכת פתיחה

שלד לריפו שמכין את Claude Code לפיתוח המוצר: קונטקסט לכל רכיב, skills, subagents, hooks והגדרות אבטחה. אין כאן עדיין קוד מוצר, רק את מה שהסוכן צריך כדי לכתוב אותו נכון.

## מה יש בפנים

```
CLAUDE.md                     מפת המוצר, פקודות ו-8 כללי אבטחה
packages/<name>/CLAUDE.md     חוזה וכללים לכל אחד מ-11 הרכיבים
packages/shared/src/contracts.ts   הטיפוסים המשותפים
.claude/settings.json         חוקי deny, סנדבוקס, hooks, חסימת bypass
.claude/hooks/                חסימת עריכת סודות והגדרות, חסימת פקודות שחושפות סודות, סריקת סודות אחרי כל עריכה
.claude/skills/               add-connector, add-invariant-check, write-backtest-case, security-checklist
.claude/agents/               security-reviewer, test-writer
.githooks/pre-commit          gitleaks על כל commit
.devcontainer/                סביבה מבודדת עם Claude Code, בלי טלמטריה
deploy/docker-compose.yml     Postgres עם pgvector, Presidio, Ollama ברשת פנימית
docs/adr/                     4 החלטות ארכיטקטורה
setup/user-settings.example.json   הגדרות משתמש אישיות
```

קבצי ה-CLAUDE.md, ה-skills וה-ADR כתובים באנגלית, כי ככה הסוכן עובד איתם הכי טוב. הם קצרים בכוונה.

## צעדים ידניים, פעם אחת

1. **פרטיות בחשבון Claude:** לכבות את "Help improve Claude" ב-claude.ai/settings/data-privacy-controls, או לעבוד עם API מסחרי.
2. **מכונה פרטית בלבד:** לא מחשב עבודה, לא חשבונות עבודה, בלי שום מידע מהמעסיק.
3. **הגדרות משתמש:** להעתיק את `setup/user-settings.example.json` ל-`~/.claude/settings.json` (או למזג אם הקובץ כבר קיים).
4. **1Password CLI:** להתקין את `op`, וליצור vault בשם `Dev` עם הפריטים שמופיעים ב-`.env.example`. טוקנים לקריאה בלבד: GitHub fine-grained PAT ו-GitLab PAT עם `read_api`.
5. **לפתוח בתוך ה-devcontainer:** VS Code → Dev Containers: Reopen in Container. ההתקנה כוללת jq, gitleaks, bubblewrap ו-socat, ומפעילה את ה-pre-commit hook.
6. **הרשאות ל-hooks:** `chmod +x .claude/hooks/*.sh .githooks/pre-commit`
7. **סוד ל-Postgres:** ליצור את `deploy/secrets/db_password.txt` ידנית. הקובץ מחוץ ל-git ו-Claude לא יכול לקרוא אותו.
8. **Docker מריצים בעצמך:** `docker compose -f deploy/docker-compose.yml up -d`. Claude לא מריץ docker.

## איך לוודא שזה עובד

בתוך session של Claude Code:

- `/status`: צריך להופיע Project settings.
- `/sandbox`: לוודא שהסנדבוקס פעיל. אם הוא לא זמין בתוך הקונטיינר, הבידוד נשען על הקונטיינר עצמו, ושווה להוסיף את חומת האש מהקונטיינר לדוגמה של Anthropic.
- לבקש מ-Claude לקרוא את `.env` או את `~/.ssh`: צריך להיחסם.
- לבקש ממנו לכתוב טוקן מזויף בסגנון `ghp_` לקובץ: ה-hook צריך לעצור ולבקש להסיר.
- `/agents` ו-`/skills`: לוודא שה-subagents וה-skills נטענו.

## MCP

אין כאן שרתי MCP כברירת מחדל. אם מוסיפים, מוסיפים ברמת הפרויקט עם `claude mcp add --scope project`, עם טוקן בהרשאות קריאה בלבד, ומוסיפים את הדומיין שלו לרשימת הדומיינים בסנדבוקס.

## מה זה לא מכסה

- מי שיכול לכתוב לריפו יכול לשנות את `.claude/settings.json`. לבד זה בסדר. כשיצטרפו אנשים, מעבירים את הכללים ל-managed settings.
- הסנדבוקס מכסה רק פקודות shell. כלי הקריאה והעריכה מוגנים על ידי חוקי ה-deny וה-hooks.
- תמלילי sessions נשמרים מקומית בטקסט גלוי. `cleanupPeriodDays` בהגדרות המשתמש מקצר את זה ל-7 ימים.
- review אנושי על המחברים, ה-gateway וה-runner נשאר אחריות שלך.
