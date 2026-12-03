// @ts-check
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**"] },
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      // Only packages/gateway may talk to a model provider (CLAUDE.md rule 2).
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@anthropic-ai/*", "openai", "ollama", "@google/generative-ai", "@google/genai",
                "cohere-ai", "@mistralai/*", "groq-sdk", "@aws-sdk/client-bedrock*",
                "@azure/openai", "ai", "@ai-sdk/*", "langchain", "@langchain/*", "llamaindex",
              ],
              message: "Model calls go through packages/gateway only.",
            },
          ],
        },
      ],
    },
  },
  {
    // The gateway is the one package allowed to talk to model providers.
    files: ["packages/gateway/**"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["**/test/**"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off", "@typescript-eslint/unbound-method": "off" },
  },
);
