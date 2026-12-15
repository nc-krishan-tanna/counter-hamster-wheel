/** The signed-in screens' paths (functional spec, Screens and where they live). */
import { Navigate, Route, Routes, useParams } from 'react-router';
import { ItemList } from '../pages/ItemList.tsx';
import { ItemPage } from '../pages/ItemPage.tsx';
import { EditorPage } from '../screens/editor/ItemEditor.tsx';
import { NotificationSettings } from '../screens/notifications/NotificationSettings.tsx';
import { ReviewsPage } from '../screens/reviews/ReviewsPage.tsx';
import { AdminActivityPage } from '../screens/settings/OrganisationTabs.tsx';
import { SettingsPage } from '../screens/settings/SettingsPage.tsx';

function ItemRoute() {
  const { itemId = '' } = useParams();
  return <ItemPage key={itemId} itemId={itemId} />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/items" replace />} />
      <Route path="/items" element={<ItemList />} />
      <Route path="/items/new" element={<EditorPage />} />
      <Route path="/items/:itemId" element={<ItemRoute />} />
      <Route path="/items/:itemId/edit" element={<EditorPage />} />
      <Route path="/account/notifications" element={<NotificationSettings />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/settings/admin-activity" element={<AdminActivityPage />} />
      <Route path="/reviews" element={<ReviewsPage />} />
      <Route path="/reviews/:proposalId" element={<ReviewsPage />} />
      <Route path="*" element={<p>This page was not found.</p>} />
    </Routes>
  );
}
