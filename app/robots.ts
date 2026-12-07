import { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
    },
    sitemap: "https://social-media-dashboard-app-cpeq.netlify.app/sitemap.xml",
  };
}

