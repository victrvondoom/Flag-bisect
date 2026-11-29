# Examples

`plan.yaml` rolls a flag out to staff, then beta users, then everyone.

Try it without writing anything:

```bash
export FLAGSMITH_TOKEN=...   # an API key from your Flagsmith instance
flag-bisect-py run examples/plan.yaml
```

Then apply it, confirming each step:

```bash
flag-bisect-py run examples/plan.yaml --apply
```
