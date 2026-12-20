# AXIOM in VS Code

AXIOM is the transactional write gate for coding agents: every agent write is checked before it
lands, applied atomically with a journal, and undone in one step.

## 1. Set up the gate

Run **AXIOM: Init** from the Command Palette. It writes the hook, MCP and gate-profile files into
the open folder so your agent's writes are checked.

## 2. Read the state

The status bar shows `AXIOM ok`, `AXIOM warn` or `AXIOM fail` for each open folder. Click it, or run
**AXIOM: Doctor**, for the report. In a folder where AXIOM was never set up the item stays neutral:
nothing is reported until you ask for it.

## 3. Review the decision journal

The **AXIOM Decisions** view lists one row per judged write, newest first, with the rule or error
code that decided it, the tool, and the time. Every step is kept so you can see exactly what the
gate allowed, denied or asked about.
