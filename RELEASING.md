# Releasing

1. `npm test` and `node scripts/sync-plugins.js --check` pass; `claude plugin validate .` and
   `agy plugin validate plugins/agy` pass.
2. The version matches in `package.json`, `.claude-plugin/marketplace.json` and the three plugin manifests.
   Move the CHANGELOG entry from "unreleased" to the date.
3. Commit, tag `v<version>`, push the branch and the tag.
4. `npm publish` (needs `npm login`). Check: `npx -y agent-tribunal@<version> doctor`.
5. Install each plugin from the GitHub repo once (README table) and run `tribunal doctor` from inside the agent.
