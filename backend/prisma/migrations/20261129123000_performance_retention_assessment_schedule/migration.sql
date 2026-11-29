CREATE TABLE public.performance_retention_assessment_schedule (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  "assessmentDay" DATE,
  "lastEvaluationId" TEXT,
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMPTZ,
  "completedAt" TIMESTAMPTZ,
  CHECK (("leaseToken" IS NULL) = ("leaseExpiresAt" IS NULL))
);
INSERT INTO public.performance_retention_assessment_schedule (id) VALUES (1);
REVOKE ALL ON TABLE public.performance_retention_assessment_schedule FROM PUBLIC;
GRANT SELECT, UPDATE ON TABLE public.performance_retention_assessment_schedule TO sabalan_application_runtime;
