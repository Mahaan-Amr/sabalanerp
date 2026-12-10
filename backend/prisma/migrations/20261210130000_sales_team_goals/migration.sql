-- CreateTable
CREATE TABLE "sales_team_goals" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "departmentId" TEXT,
    "name" TEXT NOT NULL,
    "month" TEXT,
    "monthlyMetric" TEXT,
    "indicatorId" TEXT,
    "indicatorVersion" INTEGER,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "sales_team_goals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sales_team_goals_period_check" CHECK ("startsOn" <= "endsOn"),
    CONSTRAINT "sales_team_goals_definition_check" CHECK (
        ("month" IS NOT NULL AND "monthlyMetric" IS NOT NULL AND "indicatorId" IS NULL AND "indicatorVersion" IS NULL)
        OR ("month" IS NULL AND "monthlyMetric" IS NULL AND "indicatorId" IS NOT NULL AND "indicatorVersion" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "sales_team_goal_members" (
    "goalId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,

    CONSTRAINT "sales_team_goal_members_pkey" PRIMARY KEY ("goalId","sellerId")
);

-- CreateTable
CREATE TABLE "sales_team_goal_revisions" (
    "goalId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "target" DECIMAL(28,12) NOT NULL,
    "portions" JSONB NOT NULL,
    "actorId" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_team_goal_revisions_pkey" PRIMARY KEY ("goalId","version"),
    CONSTRAINT "sales_team_goal_revisions_portions_check" CHECK (jsonb_typeof("portions") = 'object')
);

-- CreateIndex
CREATE INDEX "sales_team_goals_month_departmentId_archivedAt_idx" ON "sales_team_goals"("month", "departmentId", "archivedAt");

-- CreateIndex
CREATE INDEX "sales_team_goals_departmentId_startsOn_endsOn_idx" ON "sales_team_goals"("departmentId", "startsOn", "endsOn");

-- CreateIndex
CREATE INDEX "sales_team_goals_indicatorId_indicatorVersion_idx" ON "sales_team_goals"("indicatorId", "indicatorVersion");

-- CreateIndex
CREATE INDEX "sales_team_goal_members_sellerId_idx" ON "sales_team_goal_members"("sellerId");

-- CreateIndex
CREATE INDEX "sales_team_goal_revisions_actorId_idx" ON "sales_team_goal_revisions"("actorId");

-- AddForeignKey
ALTER TABLE "sales_team_goals" ADD CONSTRAINT "sales_team_goals_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goals" ADD CONSTRAINT "sales_team_goals_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goals" ADD CONSTRAINT "sales_team_goals_indicatorId_indicatorVersion_fkey" FOREIGN KEY ("indicatorId", "indicatorVersion") REFERENCES "seller_goal_indicator_versions"("indicatorId", "version") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goal_members" ADD CONSTRAINT "sales_team_goal_members_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "sales_team_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goal_members" ADD CONSTRAINT "sales_team_goal_members_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goal_revisions" ADD CONSTRAINT "sales_team_goal_revisions_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "sales_team_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_team_goal_revisions" ADD CONSTRAINT "sales_team_goal_revisions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

