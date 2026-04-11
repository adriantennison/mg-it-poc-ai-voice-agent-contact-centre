/**
 * LLM Orchestrator — Unit Tests
 * MG IT Solutions | AI Voice Agent POC
 */

jest.mock('@aws-sdk/client-bedrock-runtime', () => {
  const mockSend = jest.fn();
  return {
    BedrockRuntimeClient: jest.fn(() => ({ send: mockSend })),
    InvokeModelCommand: jest.fn(),
    __mockSend: mockSend,
  };
});

jest.mock('@aws-sdk/client-dynamodb', () => {
  const mockSend = jest.fn();
  return {
    DynamoDBClient: jest.fn(() => ({ send: mockSend })),
    UpdateItemCommand: jest.fn(),
    __mockSend: mockSend,
  };
});

jest.mock('@aws-sdk/util-dynamodb', () => ({
  marshall: jest.fn(obj => obj),
}));

const { __mockSend: mockBedrockSend } = require('@aws-sdk/client-bedrock-runtime');
const { handler } = require('../src/llm-orchestrator/index');

const makeBedrockResponse = (text) => ({
  body: Buffer.from(JSON.stringify({
    content: [{ text }],
    usage: { input_tokens: 100, output_tokens: 50 },
  })),
});

describe('LLM Orchestrator', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CALL_SESSIONS_TABLE = 'test-sessions';
    process.env.CUSTOMERS_TABLE = 'test-customers';
    process.env.BEDROCK_REGION = 'eu-west-2';
  });

  describe('Input validation', () => {
    test('returns 400 when callSid missing', async () => {
      const result = await handler({ body: JSON.stringify({ intent: 'balance_check' }) });
      expect(result.statusCode).toBe(400);
    });

    test('returns 400 when intent missing', async () => {
      const result = await handler({ body: JSON.stringify({ callSid: 'CA123' }) });
      expect(result.statusCode).toBe(400);
    });

    test('returns 400 when body is empty JSON', async () => {
      const result = await handler({ body: '{}' });
      expect(result.statusCode).toBe(400);
    });
  });

  describe('Happy path', () => {
    test('returns response text on successful Bedrock call', async () => {
      const { __mockSend: dynMock } = require('@aws-sdk/client-dynamodb');
      mockBedrockSend.mockResolvedValueOnce(makeBedrockResponse("Your balance is £150. Your next payment is due on the 15th."));
      dynMock.mockResolvedValueOnce({}); // UpdateItem

      const event = {
        body: JSON.stringify({
          callSid: 'CA123',
          intent: 'balance_check',
          entities: {},
          customerContext: { balance: '150', lastPayment: '25', lastPaymentDate: '1 March 2026' },
          conversationHistory: [],
        }),
      };

      const result = await handler(event);
      expect(result.statusCode).toBe(200);
      const body = JSON.parse(result.body);
      expect(body.responseText).toContain('150');
      expect(body.latencyMs).toBeGreaterThanOrEqual(0);
    });

    test('includes requiresHumanTransfer flag in response', async () => {
      const { __mockSend: dynMock } = require('@aws-sdk/client-dynamodb');
      mockBedrockSend.mockResolvedValueOnce(makeBedrockResponse("Let me help you with that."));
      dynMock.mockResolvedValueOnce({});

      const result = await handler({
        body: JSON.stringify({ callSid: 'CA123', intent: 'payment_query', conversationHistory: [] }),
      });
      const body = JSON.parse(result.body);
      expect(typeof body.requiresHumanTransfer).toBe('boolean');
    });
  });

  describe('Sentiment-triggered human transfer', () => {
    test('requiresHumanTransfer is true when intent is human_transfer', async () => {
      const { __mockSend: dynMock } = require('@aws-sdk/client-dynamodb');
      mockBedrockSend.mockResolvedValueOnce(makeBedrockResponse("Of course, let me connect you with a specialist."));
      dynMock.mockResolvedValueOnce({});

      const result = await handler({
        body: JSON.stringify({ callSid: 'CA123', intent: 'human_transfer', conversationHistory: [] }),
      });
      const body = JSON.parse(result.body);
      expect(body.requiresHumanTransfer).toBe(true);
    });

    test('requiresHumanTransfer is true when distress keywords detected in history', async () => {
      const { __mockSend: dynMock } = require('@aws-sdk/client-dynamodb');
      mockBedrockSend.mockResolvedValueOnce(makeBedrockResponse("I'm very sorry to hear that. Let me connect you right away."));
      dynMock.mockResolvedValueOnce({});

      const result = await handler({
        body: JSON.stringify({
          callSid: 'CA123',
          intent: 'payment_arrangement',
          conversationHistory: [{ role: 'user', content: "I can't cope, I'm losing my home" }],
        }),
      });
      const body = JSON.parse(result.body);
      expect(body.requiresHumanTransfer).toBe(true);
    });
  });

  describe('Error handling — fallback response', () => {
    test('returns fallback response on Bedrock error with requiresHumanTransfer:true', async () => {
      const { __mockSend: dynMock } = require('@aws-sdk/client-dynamodb');
      mockBedrockSend.mockRejectedValueOnce(new Error('Bedrock throttled'));
      dynMock.mockResolvedValueOnce({});

      const result = await handler({
        body: JSON.stringify({ callSid: 'CA123', intent: 'balance_check', conversationHistory: [] }),
      });

      expect(result.statusCode).toBe(500);
      const body = JSON.parse(result.body);
      expect(body.requiresHumanTransfer).toBe(true);
      expect(body.responseText).toContain('specialist');
    });
  });
});
