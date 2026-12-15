'use client';

import React from 'react';
import { ErpCard, ErpGlassWorkflowProgress, ErpNeumorphicCard, ErpNeumorphicWorkflowLayout } from '@/components/erp';
import { WizardNavigation } from './WizardNavigation';
import { WizardProgressBar, type WizardStep } from './WizardProgressBar';

type NavigationProps = Omit<React.ComponentProps<typeof WizardNavigation>, 'currentStep' | 'totalSteps'>;

export interface ContractWizardFrameProps {
  title: React.ReactNode;
  currentStep: number;
  navigationStep?: number;
  steps: WizardStep[];
  navigation: NavigationProps;
  notices?: React.ReactNode;
  afterNavigation?: React.ReactNode;
  clickableSteps?: boolean;
  progressLabel?: string;
  onStepClick?: (step: number) => void;
  appearance?: 'default' | 'glass';
  children: React.ReactNode;
}

type ContractWizardStageProps = Omit<
  ContractWizardFrameProps,
  'title' | 'afterNavigation'
>;

export function ContractWizardStage({
  currentStep,
  navigationStep = currentStep,
  steps,
  navigation,
  notices,
  clickableSteps = false,
  progressLabel,
  onStepClick,
  appearance = 'default',
  children,
}: ContractWizardStageProps) {
  const nextStep = steps[steps.findIndex(step => step.id === currentStep) + 1];
  const glass = appearance === 'glass';
  const actions = <WizardNavigation
    {...navigation}
    inline={glass}
    labels={{ ...navigation.labels, next: navigation.labels?.next ?? (nextStep ? `ادامه: ${nextStep.title}` : undefined) }}
    currentStep={navigationStep}
    totalSteps={steps.length}
  />;
  return (
    <>
      {glass ? <ErpGlassWorkflowProgress
        currentStep={currentStep}
        steps={steps.map(step => ({ id: step.id, label: step.title, icon: step.icon }))}
        ariaLabel={progressLabel ?? 'مراحل ایجاد قرارداد'}
        disabled={!clickableSteps}
        onStepClick={step => onStepClick?.(step)}
      /> : <WizardProgressBar
        currentStep={currentStep}
        steps={steps}
        ariaLabel={progressLabel}
        clickable={clickableSteps}
        onStepClick={onStepClick}
      />}
      {notices}
      {glass ? <ErpCard className="step-content-card min-w-0">
        <div className="min-w-0 p-4 sm:p-5">{children}</div>
        {actions}
      </ErpCard> : <>
        <ErpNeumorphicCard className="step-content-card relative z-0 mb-6 p-4 sm:mb-8 sm:p-6 lg:p-8">
          {children}
        </ErpNeumorphicCard>
        {actions}
      </>}
    </>
  );
}

export function ContractWizardFrame({
  title,
  currentStep,
  navigationStep,
  steps,
  navigation,
  notices,
  afterNavigation,
  clickableSteps = false,
  progressLabel,
  onStepClick,
  appearance,
  children,
}: ContractWizardFrameProps) {
  return (
    <ErpNeumorphicWorkflowLayout title={title} appearance={appearance}
      context={`مرحله ${(navigationStep ?? currentStep).toLocaleString('fa-IR')} از ${steps.length.toLocaleString('fa-IR')} · ${steps.find(step => step.id === currentStep)?.title || ''}`}>
      <ContractWizardStage
        currentStep={currentStep}
        navigationStep={navigationStep}
        steps={steps}
        navigation={navigation}
        notices={notices}
        clickableSteps={clickableSteps}
        progressLabel={progressLabel}
        onStepClick={onStepClick}
        appearance={appearance}
      >
        {children}
      </ContractWizardStage>
      {afterNavigation}
    </ErpNeumorphicWorkflowLayout>
  );
}
