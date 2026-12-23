// Keeps one failing card from taking the page down.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../../i18n/index.ts';
import { DashCard, DashEmpty } from '../dashboard/DashCommon';

interface Props {
  id: string;
  title: string;
  /** Changes on every refresh: a failed card gets another try with new data. */
  resetKey?: unknown;
  children: ReactNode;
}

export class CardBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Card "${this.props.id}" failed to render`, error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <DashCard title={this.props.title}>
        <DashEmpty title={t('dashboard:cardFailed.title')}>{t('dashboard:cardFailed.body')}</DashEmpty>
      </DashCard>
    );
  }
}
