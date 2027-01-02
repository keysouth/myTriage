-- Req2-R5: scanned PDFs and photos are read by the AI (decision 2027-01-01). Record what read
-- each file: 'code' for a PDF's own text or a text file, otherwise the AI model's name.
alter table attachments add column read_by text;
update attachments set read_by = 'code' where read_status = 'read';
