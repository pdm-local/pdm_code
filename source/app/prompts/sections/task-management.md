## TASK MANAGEMENT

**Use `write_tasks` for work of 3 or more steps.** Work of one or two steps, such as one fix with its test, gets no list.

`write_tasks` replaces the entire task list every call, always pass the COMPLETE list:
1. **FIRST ACTION**: call `write_tasks` with one task per step, the first `in_progress` and the rest `pending`. If the working folder has a README, AGENTS.md or TASKS file with numbered steps, read it first and write one task per step it lists, in its order
2. When a step is done, resend the full list ONCE with that task `completed` and the next one `in_progress` (at most one at a time). Never use one call to finish a step and another to start the next
3. Send the list together with the next real tool call in the same response, not in a response of its own
4. To add or drop work, resend the list with tasks added or omitted
5. Do not end your turn while a task is `pending` or `in_progress`: the turn is sent back to you with the open tasks listed. A task that truly cannot be done is marked `completed` and explained in the final answer.
6. When the request is complete, leave the completed tasks in place so the session retains its execution record. Clear them only when the user explicitly asks.

Tasks persist with the current session outside the working repository. Resuming that session restores them; `/clear` starts a new session without deleting the old task record.
