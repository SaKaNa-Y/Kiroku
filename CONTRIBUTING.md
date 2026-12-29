# Contributing to Kiroku

## Reproduce a problem

Search [existing issues](https://github.com/SaKaNa-Y/Kiroku/issues) for the same action and result. Include the Kiroku version, your macOS version and your Mac's architecture. Describe how you installed and started Kiroku, or which step failed. For a checkout, run `git rev-parse --short HEAD` to identify the revision and list the commands you used.

Use a copy of the [fictional Calendar collection](examples/records/README.md) for Records problems. Keep the folder containing `records.json` and its subfolders together. For example, open **Findings → 002** and describe what happens when you select a verification attempt. Give the smallest edit that triggers the problem and what you expected to see.

Issues and pull requests can expose everything you paste or attach. Leave out real collections, private repository names, credentials, local paths and raw logs. Check screenshots for account details. Keep suspected security vulnerabilities out of public reports.

Use the [issue chooser](https://github.com/SaKaNa-Y/Kiroku/issues/new/choose) to report a bug or propose a feature. For a feature, explain where you get stuck today and how you would check that the change helps.

## Propose a change

1. Follow the [macOS setup](README.md#run-on-macos) and choose a [focused check](TESTING.md#choose-a-check). For a fix, reproduce the failure before changing the code.
2. Use fictional inputs in tests. Keep the [Calendar expectations](examples/records/expectations.md) in sync with intentional fixture changes. Write documentation and source messages in English. Use the target language for translations and their expected text.
3. Repeat the same check, then [verify the checkout](README.md#verify-a-checkout). Include the result, platform and any checks you could not run.

Keep independent changes on separate branches from `main`. For dependent changes, target each pull request at its parent branch and describe what that layer adds. Give each layer a way to verify it on its own.
