import type { ReactNode } from 'react';
import Icon from './Icon';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  actions?: ReactNode;
}

export default function PageHeader({ title, subtitle, onBack, actions }: PageHeaderProps) {
  return (
    <header className="page-header">
      {onBack && (
        <button className="icon-button" onClick={onBack} aria-label="Go back">
          <Icon name="back" />
        </button>
      )}
      <div className="page-header__copy">
        <h1>{title}</h1>
        {subtitle && <div className="page-header__subtitle">{subtitle}</div>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </header>
  );
}
