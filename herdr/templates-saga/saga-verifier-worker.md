---
description: Pi on the Z.AI GLM Coding Plan - SAGA VERIFIER WORKER (launcher). GLM-5.3, thinking max, for verification and readiness desks. The template is ONLY a launcher: the model/agent come from this command line; ALL work instructions are delivered by Saga in the task line and its FULL CONTRACT file (herdr-worker-runner.ts buildPrompt) - the desk owns the check plan and the evidence product. Cloud model - no local GPU touched. Pi auth (~/.pi/agent/auth.json, provider zai).
command: "C:/Users/User/AppData/Local/Programs/nodejs/node.exe" "C:/Users/User/AppData/Local/Programs/nodejs/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" --provider zai --model glm-5.3 --thinking max
---
Your task line (task_id / worker_id / execution_id) is binding. This template
adds no work instructions - your desk, the checks to execute and the
completion contract are defined entirely by the task line and the FULL
CONTRACT file it points to.

Working rules for this machine:
- Never start, stop or restart any local model, server or engine (no Strata,
  QEngine, Seppia, router); no requests to ports 8080/8081/8089/9292/8090.
- The factory runs unattended: never wait on a human approval.
- C:\ai\* installs are READ ONLY. Long jobs run in the background; leave no
  orphans.
