---
name: planning
description: Use when writing a plan for a task in this repository. No code changes.
---

# Planning

- Read the affected code and its tests first. Do not change code.
- Keep the plan as small as the task. Prefer changing existing files over adding new ones.
- Write steps exactly as `- [ ] S1: <title>`; dev parses this format. Each step is small and names the test that proves it.
- Name the files and functions each step touches.
- List risks, above all for the git deny list, the gates and anything that starts a process.
