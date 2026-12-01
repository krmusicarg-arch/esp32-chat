create unique index if not exists expenses_client_request_id_unique
on family_assistant.expenses ((metadata->>'client_request_id'))
where metadata ? 'client_request_id';
