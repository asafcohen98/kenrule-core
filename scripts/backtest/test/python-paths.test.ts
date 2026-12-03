// Tests for the Saleor-shaped path rules, from their doc comments and backtest/saleor/config.yaml.
import { describe, expect, it } from "vitest";
import { domainOf, isProductionPath, isTestFile } from "../python-paths.ts";

// Shaped like domain_by_app in backtest/saleor/config.yaml, but fixed here so the tests check
// domainOf and not the current domain names in the config.
const byApp: Record<string, string[]> = {
  "checkout-pricing": ["checkout", "discount", "giftcard", "payment", "tax"],
  orders: ["order", "warehouse", "shipping", "invoice"],
  accounts: ["account", "auth", "permission", "app"],
  catalogue: ["product", "attribute", "page", "menu", "channel"],
  webhooks: ["webhook", "plugins"],
};

describe("isTestFile", () => {
  it.each([
    "saleor/checkout/tests/test_checkout_complete.py",
    "saleor/graphql/checkout/tests/mutations/test_checkout_create.py",
    "saleor/order/tests/fixtures/order.py",
    "saleor/checkout/test/helpers.py",
    "saleor/checkout/test_utils.py",
    "saleor/checkout/utils_test.py",
    "saleor/conftest.py",
    "saleor/graphql/conftest.py",
    "tests/e2e/test_checkout.py",
  ])("true: %s", (p) => {
    expect(isTestFile(p)).toBe(true);
  });

  it.each([
    "saleor/checkout/utils.py",
    "saleor/checkout/testing.py",
    "saleor/core/contest.py",
    "saleor/attestation/models.py",
    "saleor/latest/views.py",
    "saleor/graphql/checkout/mutations/checkout_create.py",
    "saleor/checkout/tests.md",
    "CHANGELOG.md",
  ])("false: %s", (p) => {
    expect(isTestFile(p)).toBe(false);
  });
});

describe("isProductionPath", () => {
  it.each([
    "saleor/checkout/utils.py",
    "saleor/graphql/checkout/mutations/checkout_create.py",
    "saleor/order/calculations.py",
    "saleor/tax/calculations/order.py",
    "saleor/__init__.py",
  ])("true: %s", (p) => {
    expect(isProductionPath(p)).toBe(true);
  });

  it.each([
    // tests
    "saleor/checkout/tests/test_checkout.py",
    "saleor/checkout/test_utils.py",
    "saleor/conftest.py",
    "saleor/order/tests/fixtures/order.py",
    // migrations
    "saleor/checkout/migrations/0042_auto_20250101_1200.py",
    "saleor/order/migrations/__init__.py",
    // static, templates, fixtures
    "saleor/static/populatedb_data.py",
    "saleor/templates/templated_email/order.py",
    "saleor/fixtures/sample.py",
    // not Python, or not under saleor/
    "saleor/graphql/schema.graphql",
    "saleor/static/populatedb_data.json",
    "saleor/checkout/README.md",
    "CHANGELOG.md",
    "setup.py",
    "tests/checkout/x.py",
    "src/saleor/checkout/utils.py",
    "saleor_extra/checkout/utils.py",
    ".github/workflows/test.py",
  ])("false: %s", (p) => {
    expect(isProductionPath(p)).toBe(false);
  });
});

describe("domainOf", () => {
  it.each([
    ["saleor/checkout/utils.py", "checkout-pricing"],
    ["saleor/discount/utils/voucher.py", "checkout-pricing"],
    ["saleor/giftcard/utils.py", "checkout-pricing"],
    ["saleor/graphql/checkout/mutations/checkout_create.py", "checkout-pricing"],
    ["saleor/graphql/payment/types.py", "checkout-pricing"],
    ["saleor/order/calculations.py", "orders"],
    ["saleor/graphql/order/mutations/order_confirm.py", "orders"],
    ["saleor/warehouse/management.py", "orders"],
    ["saleor/account/models.py", "accounts"],
    ["saleor/graphql/account/mutations/account.py", "accounts"],
    ["saleor/product/models.py", "catalogue"],
    ["saleor/plugins/manager.py", "webhooks"],
    // The app is the folder right after saleor/ (or saleor/graphql/), not a deeper one.
    ["saleor/order/checkout/helpers.py", "orders"],
    // Test files in an app folder still belong to the app.
    ["saleor/checkout/tests/test_checkout.py", "checkout-pricing"],
  ])("%s -> %s", (p, d) => {
    expect(domainOf(p, byApp)).toBe(d);
  });

  it.each([
    "saleor/core/utils.py",
    "saleor/graphql/core/types/common.py",
    "saleor/graphql/schema.graphql",
    "saleor/graphql/api.py",
    "saleor/checkout.py",
    "saleor/checkoutx/utils.py",
    "saleor/graphql/checkoutx/utils.py",
    "other/checkout/utils.py",
    "src/saleor/checkout/utils.py",
    "CHANGELOG.md",
  ])("null: %s", (p) => {
    expect(domainOf(p, byApp)).toBeNull();
  });

  it("the first domain listing an app wins", () => {
    const m = { first: ["checkout"], second: ["checkout", "order"] };
    expect(domainOf("saleor/checkout/utils.py", m)).toBe("first");
    expect(domainOf("saleor/graphql/checkout/types.py", m)).toBe("first");
    const reversed = { second: ["checkout", "order"], first: ["checkout"] };
    expect(domainOf("saleor/checkout/utils.py", reversed)).toBe("second");
  });

  it("returns null with an empty map", () => {
    expect(domainOf("saleor/checkout/utils.py", {})).toBeNull();
  });
});
