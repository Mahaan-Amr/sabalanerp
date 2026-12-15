# Business rules by topic

Start with the affected operation. Search [CONTEXT.md](../../CONTEXT.md) for the term in the last column. Follow the links in the guide to the exact decision files, especially where a later amendment changes one condition.

| Topic | Start here for | Glossary search |
| --- | --- | --- |
| [Sales](sales.md) | Contract changes, stone quantities, allocation replay, seller reports and goals | `Sales Contract Correction Opportunity`, `هدف تیمی فروش` |
| [Partner Sales and CRM](partners.md) | Case numbering, prices, activation, Customer identity and permissions | `پرونده فروش همکار` |
| [Dispatch](dispatch.md) | Eligibility, driver identity, invoices, exits, delivery receipts and Project Returns | `سقف تخصیص قلم مرجوعی پروژه` |
| [People](people.md) | Hiring, access, shifts, attendance, payroll and biometrics | `Employment Relationship` |
| [Accounting and Purchasing](accounting.md) | Posting, receipts, supplier orders, closing and Sepidar authority transfer | `دریافت قطعی چک مشتری`, `نیاز خرید سبلان` |

For example, run `rg -n -F -A 3 'هدف تیمی فروش' CONTEXT.md` from the repository root. Several [decision numbers](../adr/README.md) are shared. Cite the full filename. A recorded decision alone does not establish rollout. Flag conflicts before changing behavior, including the [open Partner dispatch question](dispatch.md#can-this-contract-proceed).
