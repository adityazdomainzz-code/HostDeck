import { Link } from 'react-router-dom';
import { PasswordForm } from '../components/PasswordForm.jsx';
import { Card, Page, Rows } from '../components/ui.jsx';
import { useSession } from '../lib/session.js';

export function Account() {
  const { user } = useSession();
  return (
    <Page title="Account">
      <div className="stagger grid items-start gap-5 lg:grid-cols-2">
        <Card title="Your details"><Rows rows={[['Username', user.username], ['Email', user.email], ['Plan', user.plan ? <Link key="p" to="/dashboard" className="font-medium text-brand">{user.plan.name}</Link> : 'No plan yet']]} /></Card>
        <Card title="Password"><PasswordForm /></Card>
      </div>
    </Page>
  );
}
