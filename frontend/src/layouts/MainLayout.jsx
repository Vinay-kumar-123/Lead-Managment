import React from 'react';
import Navbar from './Navbar.jsx';
import Footer from './Footer.jsx';

export default function MainLayout({ children }) {
  return (
    <div className="min-h-screen flex flex-col bg-background selection:bg-accent/20 selection:text-primary">
      <Navbar />
      <main className="flex-1 pt-16 sm:pt-20" id="main-content">
        {children}
      </main>
      <Footer />
    </div>
  );
}
