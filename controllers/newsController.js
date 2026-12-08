const { createNewsService } = require("../services/industryNews");

const newsService = createNewsService();

exports.newsService = newsService;

exports.getIndustryNews = async (req, res) => {
  try {
    const news = await newsService.getNews();
    res.set("Cache-Control", "private, max-age=300");
    res.json(news);
  } catch (error) {
    console.error("NEWS ERROR:", error);
    res.status(502).json({ message: "Industry news is unavailable right now. Please try again later." });
  }
};
