# Payment Query Prompt Template

## Use Case
Customer enquiring about payment details — balance, next due date, payment method.

## Context Variables
- `{customer_name}` — first name if verified
- `{balance}` — outstanding balance in GBP
- `{next_due_date}` — next payment due date (DD Month YYYY)
- `{last_payment}` — last payment amount
- `{last_payment_date}` — last payment date

## Prompt Injection (appended to system prompt)

```
PAYMENT QUERY CONTEXT:
- Customer balance: £{balance}
- Next payment due: {next_due_date}
- Last payment: £{last_payment} on {last_payment_date}
- Payment methods accepted: debit card, bank transfer, standing order

COMPLIANCE RULES:
- Quote only the balance on record — never estimate or adjust verbally
- If customer disputes the balance, acknowledge and offer to raise a dispute
- Do not discuss interest, charges, or fees unless directly asked
- If asked for a payment link, advise: "I can send you a secure payment link by SMS"
```

## Example Responses

**Balance enquiry:**
> "Your current outstanding balance is £[amount]. Your next payment of £[amount] is due on [date]."

**Missed payment:**
> "I can see a payment of £[amount] was due on [date]. Would you like to make this payment now, or would it help to discuss a payment arrangement?"

**Payment confirmation:**
> "I can confirm your payment of £[amount] was received on [date]. Your current balance is £[remaining]."

## Escalation Triggers
- Customer mentions they cannot afford to pay → switch to `payment_arrangement` intent
- Customer disputes the balance → switch to `dispute` intent
- Customer mentions hardship, mental health, or financial crisis → immediate human transfer
