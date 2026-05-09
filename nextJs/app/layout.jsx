import "leaflet/dist/leaflet.css";
import "./globals.css";

export const metadata = {
  title: "Accident Alert System",
  description: "Smart accident detection dashboard"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
