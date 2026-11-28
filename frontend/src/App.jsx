import React from 'react';
import AppRoutes from './routes/AppRoutes.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ProviderAuthProvider } from './context/ProviderAuthContext.jsx';
import { SsrDataProvider } from './context/SsrDataContext.jsx';

export default function App({ ssrData = null }) {
  return (
    <SsrDataProvider value={ssrData}>
      <AuthProvider>
        <ProviderAuthProvider>
          <AppRoutes />
        </ProviderAuthProvider>
      </AuthProvider>
    </SsrDataProvider>
  );
}
