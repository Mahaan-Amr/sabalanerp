-- CreateTable
CREATE TABLE "seller_goal_indicators" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "archivedById" TEXT,

    CONSTRAINT "seller_goal_indicators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_goal_indicator_versions" (
    "indicatorId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "unit" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_goal_indicator_versions_pkey" PRIMARY KEY ("indicatorId","version")
);

-- CreateTable
CREATE TABLE "seller_goals" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "indicatorId" TEXT NOT NULL,
    "indicatorVersion" INTEGER NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "seller_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_goal_revisions" (
    "goalId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "target" DECIMAL(28,12) NOT NULL,
    "actorId" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_goal_revisions_pkey" PRIMARY KEY ("goalId","version")
);

-- CreateIndex
CREATE INDEX "seller_goal_indicators_departmentId_idx" ON "seller_goal_indicators"("departmentId");

-- CreateIndex
CREATE INDEX "seller_goal_indicator_versions_actorId_idx" ON "seller_goal_indicator_versions"("actorId");

-- CreateIndex
CREATE INDEX "seller_goals_indicator_version_range_idx" ON "seller_goals"("indicatorId", "indicatorVersion", "startsOn", "endsOn");

-- CreateIndex
CREATE UNIQUE INDEX "seller_goals_seller_indicator_range_key" ON "seller_goals"("sellerId", "indicatorId", "startsOn", "endsOn");

-- CreateIndex
CREATE INDEX "seller_goal_revisions_actorId_idx" ON "seller_goal_revisions"("actorId");

-- AddForeignKey
ALTER TABLE "seller_goal_indicators" ADD CONSTRAINT "seller_goal_indicators_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goal_indicators" ADD CONSTRAINT "seller_goal_indicators_archivedById_fkey" FOREIGN KEY ("archivedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goal_indicator_versions" ADD CONSTRAINT "seller_goal_indicator_versions_indicatorId_fkey" FOREIGN KEY ("indicatorId") REFERENCES "seller_goal_indicators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goal_indicator_versions" ADD CONSTRAINT "seller_goal_indicator_versions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goals" ADD CONSTRAINT "seller_goals_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goals" ADD CONSTRAINT "seller_goals_indicatorId_indicatorVersion_fkey" FOREIGN KEY ("indicatorId", "indicatorVersion") REFERENCES "seller_goal_indicator_versions"("indicatorId", "version") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goal_revisions" ADD CONSTRAINT "seller_goal_revisions_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "seller_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goal_revisions" ADD CONSTRAINT "seller_goal_revisions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.seller_goal_indicators
  ADD CONSTRAINT seller_goal_indicators_archival_pair CHECK (("archivedAt" IS NULL) = ("archivedById" IS NULL)),
  ADD CONSTRAINT seller_goal_indicators_version_positive CHECK ("version" > 0);
ALTER TABLE public.seller_goal_indicator_versions
  ADD CONSTRAINT seller_goal_indicator_versions_valid_definition CHECK (
    "version" > 0 AND jsonb_typeof("filters") = 'object'
    AND "unit" IN ('TOMAN', 'COUNT', 'PERCENT', 'DAY', 'M2', 'M', 'PIECE')
    AND "direction" IN ('AT_LEAST', 'AT_MOST')
  );
ALTER TABLE public.seller_goals
  ADD CONSTRAINT seller_goals_valid_range CHECK ("startsOn" <= "endsOn"),
  ADD CONSTRAINT seller_goals_version_positive CHECK ("version" > 0);
ALTER TABLE public.seller_goal_revisions
  ADD CONSTRAINT seller_goal_revisions_valid_target CHECK ("version" > 0 AND "target" >= 0);

REVOKE ALL ON TABLE public.seller_goal_indicators, public.seller_goal_indicator_versions,
  public.seller_goals, public.seller_goal_revisions FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    REVOKE ALL ON TABLE public.seller_goal_indicators, public.seller_goal_indicator_versions,
      public.seller_goals, public.seller_goal_revisions FROM sabalan_application_runtime;
    GRANT SELECT, INSERT ON TABLE public.seller_goal_indicators, public.seller_goal_indicator_versions,
      public.seller_goals, public.seller_goal_revisions TO sabalan_application_runtime;
    GRANT UPDATE ("version", "archivedAt", "archivedById") ON public.seller_goal_indicators TO sabalan_application_runtime;
    GRANT UPDATE ("version", "archivedAt") ON public.seller_goals TO sabalan_application_runtime;
  END IF;
END $$;

