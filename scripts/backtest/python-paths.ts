// Path rules for a Python/Django repo laid out like Saleor: saleor/<app>/..., tests next to code.

/** Tests: any "tests" or "test" folder, test_X.py, X_test.py and conftest.py. */
export function isTestFile(path: string): boolean {
  return (
    /(^|\/)tests?\//.test(path) ||
    /(^|\/)(test_[^/]*|[^/]*_test)\.py$|(^|\/)conftest\.py$/.test(path)
  );
}

/** Application code under the package, minus tests, migrations, schema dumps and fixtures. */
export function isProductionPath(path: string): boolean {
  return (
    /^saleor\/.*\.py$/.test(path) &&
    !isTestFile(path) &&
    !/\/migrations\//.test(path) &&
    !/\/(static|templates|fixtures)\//.test(path)
  );
}

export function domainOf(path: string, byApp: Record<string, string[]>): string | null {
  const m = /^saleor\/(?:graphql\/)?([a-z_]+)\//.exec(path);
  const app = m?.[1];
  if (!app) return null;
  for (const [domain, apps] of Object.entries(byApp)) if (apps.includes(app)) return domain;
  return null;
}
