{{common}}

Stage selfreview: review the current diff against the base {{base}} (git diff {{base}}..., read-only). You did not write this change: judge it against the issue in {{dir}}/context.md and the plan listed above (if there is one). Check correctness, scope creep, tests, repo conventions, and leftover comments or debug code. Write findings (priority ordered, with file:line) to {{dir}}/review.md, then fix every high/medium finding and list what you fixed.
