DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    GRANT USAGE ON SEQUENCE public.project_return_invoice_serial_seq TO sabalan_application_runtime;
  END IF;
END $$;
