-- Fix: postgres.js sent JSON text to a jsonb parameter as a JSON string, so these columns
-- held a string such as "[{...}]" instead of the array itself. The code now casts through
-- text; this unwraps rows written before that.
update labels set safety = (safety #>> '{}')::jsonb where jsonb_typeof(safety) = 'string';
update deliveries set sent = (sent #>> '{}')::jsonb where jsonb_typeof(sent) = 'string';
update deliveries set detail = (detail #>> '{}')::jsonb where jsonb_typeof(detail) = 'string';
