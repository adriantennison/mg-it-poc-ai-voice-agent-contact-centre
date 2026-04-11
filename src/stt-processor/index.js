/**
 * STT Processor — Deepgram Nova-3
 * MG IT Solutions | AI Voice Agent POC
 *
 * Receives: base64-encoded audio chunk from Twilio media stream
 * Returns: transcript text + confidence score
 * Target: <200ms transcription latency
 */

const https = require('https');
const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});

const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
const DEEPGRAM_URL = 'api.deepgram.com';

exports.handler = async (event) => {
  const { callSid, audioChunk, encoding, sampleRate, language } = JSON.parse(event.body || '{}');

  if (!callSid || !audioChunk) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: 'callSid and audioChunk required' }),
    };
  }

  try {
    const audioBuffer = Buffer.from(audioChunk, 'base64');
    const transcript = await transcribeWithDeepgram(audioBuffer, {
      encoding: encoding || 'mulaw',
      sampleRate: sampleRate || 8000,
      language: language || 'en-GB',
    });

    // Update session with latest transcript
    if (transcript.text && transcript.confidence > 0.6) {
      await dynamo.send(new UpdateItemCommand({
        TableName: process.env.CALL_SESSIONS_TABLE,
        Key: marshall({ call_sid: callSid }),
        UpdateExpression: 'SET last_transcript = :t, stt_confidence = :c, updated_at = :u',
        ExpressionAttributeValues: marshall({
          ':t': transcript.text,
          ':c': transcript.confidence,
          ':u': new Date().toISOString(),
        }),
      }));
    }

    console.log(JSON.stringify({
      level: 'INFO',
      event: 'stt_complete',
      callSid,
      words: transcript.words,
      confidence: transcript.confidence,
      durationMs: transcript.durationMs,
    }));

    return {
      statusCode: 200,
      body: JSON.stringify({
        transcript: transcript.text,
        confidence: transcript.confidence,
        words: transcript.wordCount,
        isFinal: transcript.isFinal,
        durationMs: transcript.durationMs,
      }),
    };
  } catch (err) {
    console.error(JSON.stringify({ level: 'ERROR', event: 'stt_error', callSid, error: err.message }));
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'STT processing failed', transcript: '', confidence: 0 }),
    };
  }
};

/**
 * Transcribe audio via Deepgram REST API
 */
function transcribeWithDeepgram(audioBuffer, options) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const params = new URLSearchParams({
      model: 'nova-3',
      language: options.language,
      encoding: options.encoding,
      sample_rate: options.sampleRate.toString(),
      punctuate: 'true',
      smart_format: 'true',
      utterances: 'false',
      tier: 'nova',
    });

    const reqOptions = {
      hostname: DEEPGRAM_URL,
      path: `/v1/listen?${params}`,
      method: 'POST',
      headers: {
        Authorization: `Token ${DEEPGRAM_API_KEY}`,
        'Content-Type': 'audio/*',
        'Content-Length': audioBuffer.length,
      },
    };

    const req = https.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          const result = parsed?.results?.channels?.[0]?.alternatives?.[0];
          if (!result) {
            return resolve({ text: '', confidence: 0, wordCount: 0, isFinal: true, durationMs: Date.now() - startTime });
          }
          resolve({
            text: result.transcript || '',
            confidence: result.confidence || 0,
            wordCount: (result.words || []).length,
            words: result.words || [],
            isFinal: true,
            durationMs: Date.now() - startTime,
          });
        } catch (e) {
          reject(new Error(`Deepgram parse error: ${e.message}`));
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(10000, () => {
      req.destroy();
      reject(new Error('Deepgram request timeout'));
    });

    req.write(audioBuffer);
    req.end();
  });
}
