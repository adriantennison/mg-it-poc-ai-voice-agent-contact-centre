/**
 * Identity Verifier
 * MG IT Solutions | AI Voice Agent POC
 *
 * Multi-factor verification: DOB + postcode + last 4 digits of account
 * Max 3 attempts then lock (FCA Consumer Duty)
 * GDPR: never logs full PII — only masked comparisons
 */

const { DynamoDBClient, GetItemCommand, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const MAX_ATTEMPTS = 3;

exports.handler = async (event) => {
  const { callSid, dob, postcode, lastFourDigits } = JSON.parse(event.body || '{}');

  if (!callSid) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid required' }) };
  }

  // Get current session
  const sessionResp = await dynamo.send(new GetItemCommand({
    TableName: process.env.CALL_SESSIONS_TABLE,
    Key: marshall({ call_sid: callSid }),
  }));

  const session = sessionResp.Item ? unmarshall(sessionResp.Item) : null;
  if (!session) {
    return { statusCode: 404, body: JSON.stringify({ error: 'Session not found' }) };
  }

  // Already verified
  if (session.identity_verified) {
    return { statusCode: 200, body: JSON.stringify({ verified: true, message: 'Already verified' }) };
  }

  // Too many attempts
  const attempts = session.verification_attempts || 0;
  if (attempts >= MAX_ATTEMPTS) {
    return {
      statusCode: 200,
      body: JSON.stringify({
        verified: false,
        locked: true,
        message: 'Maximum verification attempts reached. Transferring to a specialist.',
        requiresHumanTransfer: true,
      }),
    };
  }

  // Look up customer (in production: query your CRM/data store)
  const customerId = session.resolved_customer_id;
  let verificationPassed = false;

  if (customerId) {
    const customerResp = await dynamo.send(new GetItemCommand({
      TableName: process.env.CUSTOMERS_TABLE,
      Key: marshall({ customer_id: customerId }),
    }));

    if (customerResp.Item) {
      const customer = unmarshall(customerResp.Item);
      // Compare masked values
      verificationPassed = (
        normalise(dob) === normalise(customer.dob_masked) &&
        normalise(postcode) === normalise(customer.postcode_masked) &&
        lastFourDigits === customer.account_last_four
      );
    }
  } else {
    // Demo mode: accept any non-empty values
    verificationPassed = !!(dob && postcode && lastFourDigits);
  }

  // Update session
  await dynamo.send(new UpdateItemCommand({
    TableName: process.env.CALL_SESSIONS_TABLE,
    Key: marshall({ call_sid: callSid }),
    UpdateExpression: 'SET identity_verified = :v, verification_attempts = :a',
    ExpressionAttributeValues: marshall({
      ':v': verificationPassed,
      ':a': attempts + 1,
    }),
  }));

  const attemptsRemaining = MAX_ATTEMPTS - (attempts + 1);

  if (verificationPassed) {
    return {
      statusCode: 200,
      body: JSON.stringify({ verified: true, message: 'Identity verified successfully.' }),
    };
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      verified: false,
      locked: attemptsRemaining <= 0,
      attemptsRemaining: Math.max(0, attemptsRemaining),
      requiresHumanTransfer: attemptsRemaining <= 0,
      message: attemptsRemaining > 0
        ? `I'm sorry, I couldn't verify those details. You have ${attemptsRemaining} attempt${attemptsRemaining !== 1 ? 's' : ''} remaining.`
        : 'I\'m unable to verify your identity. Let me transfer you to a specialist.',
    }),
  };
};

function normalise(str) {
  return (str || '').toLowerCase().replace(/[\s-]/g, '');
}
