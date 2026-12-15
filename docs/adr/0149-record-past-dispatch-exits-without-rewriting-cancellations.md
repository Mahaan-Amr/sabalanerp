# Record past dispatch exits without rewriting cancellations

A global Manager or Admin may record a departure that already happened against the waybill valid at the time, even without an exit authorization. The record carries the actual departure time, recording time, and actor, with optional explanation and no second approval. An expired authorization for a vehicle still on site uses ordinary driver reconfirmation on the same valid waybill.

A later cancellation remains part of the record. The past exit consumes the original allocation and reconciles its matching cancellation release, with any conflicting loading surfaced before commit. The buyer receipt-confirmation message requires an explicit selection and a valid receipt confirmation, and it is never enqueued twice for the same departure.
