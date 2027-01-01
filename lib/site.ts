// Built-in content. The site shows this wherever the matching WordPress field is empty,
// and everywhere when no WordPress is configured.

export const site = {
  name: "Olea Social",
  tagline: "The modern Eastern Mediterranean in the heart of Covent Garden.",
  address: {
    line1: "10 Upper St Martin's Lane",
    city: "London",
    postcode: "WC2H 9FB",
  },
  phone: "+44 20 3149 1016",
  phoneHref: "tel:+442031491016",
  email: "booking@oleasocial.co.uk",
  bookingUrl:
    "https://www.opentable.co.uk/booking/restref/availability?lang=en-GB&correlationId=cb23b425-3861-4c8d-998e-2ef41d1075c5&restRef=334638&otSource=Restaurant%20website",
  hours: [
    { days: "Monday – Friday", time: "11:30am – 11:30pm" },
    { days: "Saturday – Sunday", time: "11:30am – 11:30pm" },
  ],
  mapsUrl: "https://maps.app.goo.gl/uB2yXdj9VMmqxZVC6",
  // Pin for the OpenStreetMap embed on the contact page.
  mapLocation: { lat: 51.51318, lon: -0.12715 },
  // Add profile URLs here to show them in the footer.
  social: [] as { label: string; href: string }[],
};

export const nav = [
  { href: "/about", label: "About Us" },
  { href: "/menu", label: "Menu" },
  { href: "/private-dining", label: "Group Booking" },
  { href: "/whats-on", label: "What's On" },
  { href: "/contact", label: "Contact" },
  { href: "/blog", label: "Blog" },
];

export const home = {
  intro:
    "Welcome to Olea Social.",
  introSub:
    "Where the spirit of the modern Eastern Mediterranean brings people together over great food, vibrant flavours and shared experiences. From day to night, it's a place to eat, drink, connect and enjoy the moment in the heart of Covent Garden.",
  body: "It's time to discover the modern Eastern Mediterranean. Explore a menu inspired by the coasts of Turkey, Greece, Spain, Italy, Morocco and France, where fresh ingredients meet timeless cooking techniques and a contemporary touch. From the kitchen to the bar, everything at Olea Social is made for sharing.",
  promos: [
    {
      id: "set-lunch",
      eyebrow: "Make lunch worth looking forward to",
      title: "Lunch at Olea Social",
      body: [
        "Choose from Mediterranean-inspired starters and mains, from Babaganoush and Hummus to Chicken Tagine, Pide and Vegetable Moussaka.",
        "Perfect for a quick weekday lunch, a business catch-up or a leisurely afternoon.",
      ],
      cta: { label: "Book your table", href: site.bookingUrl },
      image: "/images/lunch-at-olea-2027.jpg",
      alt: "Friends sharing lamb shank, grilled kofte, moussaka and couscous with red wine at a marble table",
    },
  ],
};

export const story = {
  title: "Our story",
  paragraphs: [
    "Olea Social began with a simple idea: to bring the flavours and food cultures of the Mediterranean together under one roof.",
    "The vision came before the restaurant itself – a place inspired by the generosity, simplicity and sociability of Mediterranean dining, drawing freely from across the region rather than defining itself through any single cuisine.",
    "When the opportunity arose to take on Olea's Covent Garden site, its generosity of space offered the chance to bring the concept to life. Olea could become more than somewhere to eat: a restaurant and bar built around gathering, sharing and spending time together.",
  ],
  name: [
    "The name reflects that same idea. Olea, the botanical name associated with the olive tree, connects the restaurant to something shared across much of the Mediterranean – its landscapes, its food and its culture of hospitality. Social expresses the other half of the idea: food as something best enjoyed together.",
    "Today, Olea continues to evolve, but that original idea remains at its heart – a contemporary expression of Mediterranean food, hospitality and social life in the heart of Covent Garden.",
  ],
  regions: ["Turkey", "Greece", "Spain", "Italy", "Morocco", "France"],
  slides: [
    { src: "/images/our-story-1.jpg", alt: "Olea Social dining room with a hanging garden ceiling and herringbone terracotta floor" },
    { src: "/images/our-story-2.jpg", alt: "Tables set beside Olea Social's tall street-facing windows" },
    { src: "/images/our-story-3.jpg", alt: "The marble-topped bar with green stools and back-lit shelves of bottles" },
  ],
  gallery: [
    { src: "/images/about-us-1.webp", alt: "Two guests toasting with white wine over a table of meze at Olea Social" },
    { src: "/images/about-us-2.webp", alt: "A green banquette and marble table set beside Olea Social's tall street-facing windows" },
    { src: "/images/about-us-3.webp", alt: "A chef holding a freshly baked pide on the pass" },
    { src: "/images/about-us-4.webp", alt: "A guest opening the Olea Social menu beside a glass of white wine" },
    { src: "/images/our-story-1.jpg", alt: "Olea Social dining room with a hanging garden ceiling and herringbone terracotta floor" },
  ],
};

export const privateDining =
  "Made for sharing, celebrating and coming together. From relaxed lunches and group dinners to special celebrations and corporate gatherings, Olea Social offers a vibrant setting for memorable Eastern Mediterranean dining in the heart of Covent Garden.";

export type WhatsOnItem = {
  slug: string;
  title: string;
  category: "Festive" | "Menus" | "Events";
  summary: string;
  image: string;
  alt: string;
  menu?: string;
  date?: string;
  /** Wide banner shown uncropped at the top of the detail page. */
  banner?: string;
  bannerAlt?: string;
  /** Extra paragraphs for the detail page. */
  details?: string[];
  /** Last day of the event (YYYY-MM-DD, London time). The day after, it moves to Past events. */
  endsOn?: string;
  /** Feature in the home page What's On row. */
  showOnHome?: boolean;
};

export const whatsOn = {
  eyebrow: "Events & updates",
  title: "What's on at Olea Social",
  intro:
    "Seasonal celebrations, special gatherings and moments worth sharing. Find your next reason to visit Olea Social in the heart of Covent Garden.",
  items: [
    {
      slug: "pre-theatre-dining",
      title: "Before the Curtain Rises at Olea Social",
      category: "Menus",
      summary:
        "Make dining part of your West End experience at Olea Social. Located in the heart of Covent Garden, just moments from London's most iconic theatres, our pre-theatre menu brings together authentic Mediterranean flavours, carefully selected ingredients and a modern culinary touch.",
      details: [
        "Whether you're heading to a musical, a play or a special performance, join us for a memorable dining experience in a warm and stylish setting before the curtain rises.",
      ],
      image: "/images/pre-theatre-dining.jpg",
      alt: "Guest cutting into a baked moussaka in tomato sauce, with a glass of red wine on a marble table",
      menu: "pre-theatre",
    },
    {
      slug: "festive-season",
      title: "Festive season at Olea Social",
      category: "Festive",
      summary:
        "Celebrate the festive season at Olea Social with specially curated menus, vibrant Mediterranean flavours and a warm, lively atmosphere — perfect for Christmas lunches, group dinners and festive celebrations in Covent Garden.",
      image: "/images/festive-card.png",
      alt: "Olea Social shopfront at night, lit sign and windows decorated with gold and silver baubles",
      menu: "christmas",
      endsOn: "2026-12-31",
      showOnHome: true,
    },
    {
      slug: "kizlarla-bulusuyoruz",
      title: "Girls’ Get-Together",
      category: "Events",
      summary:
        "Join us at Olea Social on 7 November for Girls’ Get-Together — an evening of great conversations, new connections and plenty of fun!",
      details: [
        "Ready for an unforgettable evening with the girls in London? Hosted in collaboration with SuSu × INO Beauty, this special evening will also feature a live performance by Gizem Özbek.",
        "Come along and be part of an evening to remember!",
      ],
      image: "/images/event-girls-get-together-en.webp",
      alt: "Poster for Girls’ Get-Together by SuSu × INO Beauty at Olea Social, London, on 7 November at 7:30 pm with Gizem Özbek live",
      banner: "/images/banner-girls-get-together-en.webp",
      bannerAlt: "Girls’ Get-Together: illustration of friends sharing drinks on a London terrace beside Big Ben",
      date: "7 November 2026 · 7:30 pm",
      endsOn: "2026-11-07",
    },
    {
      slug: "ekim-kahvalti-bulusmasi",
      title: "October Breakfast Gathering",
      category: "Events",
      summary:
        "Join us with your little ones for a Sunday filled with Halloween fun, delicious food and great company, in collaboration with Anneler Kulübü Londra.",
      details: [
        "We’re delighted to welcome mums and their little ones to a special Halloween breakfast at Olea Social, Covent Garden, on Sunday 25 October.",
        "Enjoy a generous traditional Turkish sharing breakfast, featuring a selection of cheeses, breakfast favourites, freshly cooked menemen and warm poğaça pastries. With unlimited Turkish tea, it’s the perfect opportunity to relax and enjoy a leisurely Sunday breakfast with loved ones.",
        "While mums enjoy breakfast and a catch-up, little ones can join in the Halloween fun with costumes, face painting, creative arts and crafts, colouring activities, a dedicated photo area and a play corner.",
        "Adult tickets are £45. Children aged 0–5 can enjoy the sharing breakfast with their parents free of charge. Tickets for children aged 5–11 are £15, including breakfast. Children aged 11 and over require an adult ticket.",
      ],
      image: "/images/event-october-breakfast-en.webp",
      alt: "Poster for the October Breakfast Gathering Halloween Special with Anneler Kulübü Londra at Olea Social on Sunday 25 October, 11 am to 2 pm, £45",
      banner: "/images/banner-october-breakfast-en.webp",
      bannerAlt: "October Breakfast Gathering: illustration of mums and children in Halloween costumes sharing breakfast",
      date: "Sunday 25 October 2026 · 11:00 am – 2:00 pm · £45 per adult",
      endsOn: "2026-10-25",
    },
  ] satisfies WhatsOnItem[],
};

export type PostSource = {
  slug: string;
  title: string;
  /** Page title for search results and browser tabs. Defaults to the title. */
  metaTitle?: string;
  /** Shown on the blog list and used as the meta description. */
  excerpt: string;
  /** Optional. Posts without one show as text only. */
  image?: string;
  alt?: string;
  date: string;
  intro: string[];
  sections: { heading: string; body: string[] }[];
  outro?: string;
  /** Optional link for the closing line. */
  outroHref?: string;
};

export const posts: PostSource[] = [
  {
    // The client's text (December 2026). The WordPress copy has the show titles in italics and
    // "Forest of Theatre" in bold; these built-in sections are plain text.
    slug: "christmas-in-covent-garden-things-to-do",
    title: "Christmas in Covent Garden",
    metaTitle: "Christmas in Covent Garden: Things to Do | Olea Social",
    excerpt:
      "Explore the Covent Garden Christmas tree, the Apple Market and the Seven Dials lights, then settle in for festive Mediterranean dining at Olea Social.",
    image: "/images/blog-christmas-in-covent-garden.jpg",
    alt: "Olea Social dining room at Christmas, with a decorated tree beside a green velvet booth",
    date: "2026-12-10",
    intro: [
      "A festive lunch or dinner at Olea Social offers a wonderful occasion to spend time in Covent Garden. If you’re joining us this December, allow a little time before or after your reservation to explore the neighbourhood. From the Christmas tree and the Apple Market to the lights of Seven Dials, there is plenty to enjoy within a short walk of our restaurant.",
    ],
    sections: [
      {
        heading: "See the Covent Garden Christmas tree",
        body: [
          "The 50-foot Christmas tree makes a fitting first stop, particularly if you’re meeting guests arriving from different parts of London. Adorned with lights and baubles, the spruce is especially striking after dusk. Through 31 December, daily snow flurries take place by the tree between midday and 9 pm.",
        ],
      },
      {
        heading: "Browse the Apple Market and discover the Forest of Theatre",
        body: [
          "Step inside the Market Building to see the oversized bells and baubles suspended above the walkways. The Apple Market is well worth a visit if you’re looking for a distinctive gift, with antiques on Mondays and handcrafted pieces throughout the rest of the week.",
          "While you’re there, take time to see the Forest of Theatre, a free installation of Christmas trees inspired by West End productions including MAMMA MIA!, SIX and My Neighbour Totoro. The display runs until 3 January 2027.",
        ],
      },
      {
        heading: "Discover Seven Dials and Neal’s Yard",
        body: [
          "As evening approaches, take a walk through the cobbled streets of Seven Dials beneath the festive lights. Turn into Neal’s Yard along the way to see its colourful façades tucked away in a small courtyard. Both are easily explored at a leisurely pace before dinner.",
        ],
      },
      {
        heading: "Step inside the Royal Opera House",
        body: [
          "For a closer look at Covent Garden’s theatrical heritage, the Royal Ballet and Opera offers guided tours of its landmark home. A 30-minute exhibition tour can fit comfortably around lunch, while families visiting from 13 December can look for The Nutcracker adventure tour, designed for children aged five to twelve.",
        ],
      },
      {
        heading: "Join us for festive dining at Olea Social",
        body: [
          "After a morning at the market or a walk beneath the lights, we invite you to settle in at Olea Social. Our festive menu begins with Mediterranean starters served to share, followed by each guest’s choice of main course and dessert. The shared first course leaves time to catch up over a drink as the first plates make their way around the table.",
          "Whether you’re hosting an end-of-year lunch for colleagues or bringing family and friends together for dinner, we look forward to welcoming you to Olea Social this festive season.",
        ],
      },
    ],
    outro: "Reserve Your Festive Table at Olea Social",
    outroHref: site.bookingUrl,
  },
  {
    slug: "christmas-private-dining",
    title: "A Christmas to Remember in Our Private Dining Rooms",
    metaTitle: "Christmas Celebrations & Private Dining Rooms | Olea Social",
    excerpt:
      "Bring friends, family or colleagues together at Olea Social. Explore our private dining rooms and plan your Christmas party with our festive set menu.",
    date: "2026-11-10",
    intro: [
      "The best part of Christmas is getting everyone together. The friends you have been meaning to catch up with, the colleagues who have shared a busy year, the family you never quite get enough time with.",
      "At Olea Social, we love being part of those moments. This festive season, we invite you to gather around our table, enjoy our food and make time for each other.",
    ],
    sections: [
      {
        heading: "A Little Space for Your Celebration",
        body: [
          "Our private dining rooms bring a more personal feel to your Christmas gathering. Whether you are planning a dinner with close friends or a Christmas party for your team, having a space for your guests makes the occasion feel that little bit more special.",
          "There is room for the conversations, the laughter and the end-of-year toast. Settle in with your guests and let us look after you.",
        ],
      },
      {
        heading: "Christmas Around Our Table",
        body: [
          "Our modern Eastern Mediterranean flavours are at the heart of our festive set menu. This is how we like to celebrate: delicious food, glasses raised and everyone enjoying themselves around the table.",
          "Join us for a festive lunch or spend the evening with us. Whatever you have planned, we want your private dining experience to feel warm and welcoming from the moment you arrive.",
        ],
      },
      {
        heading: "A Christmas Party for the People You Work With",
        body: [
          "After a year of busy days and shared achievements, it is lovely to spend time together away from work.",
          "Bring your team to Olea Social for a Christmas party, say thank you over a festive meal and enjoy the chance to catch up properly. Our private dining rooms offer a setting for bringing colleagues together, whether you are planning a lunchtime gathering or an evening celebration.",
          "And if someone has a few words to say before the meal, there is always a reason for one more toast.",
        ],
      },
      {
        heading: "Friends, Family and Festive Catch-Ups",
        body: [
          "Some Christmas traditions start with a simple dinner invitation.",
          "Perhaps it is your annual gathering with friends, a family meal before everyone heads away for the holidays or a Christmas celebration you have been looking forward to for months.",
          "We would love to welcome you. Choose a date, bring your favourite people and enjoy being together. We will take care of the meal — and the washing-up.",
        ],
      },
      {
        heading: "Let’s Plan Your Christmas Gathering",
        body: [
          "If you have a private dining room in mind for your celebration, speak to our team about the spaces available at Olea Social.",
          "Tell us a little about your plans, your preferred date and how many guests will be joining you. We can discuss our private dining rooms, festive menu and any dietary requirements together.",
          "We look forward to celebrating with you.",
        ],
      },
    ],
    outro: "Plan your Christmas gathering at Olea Social",
    outroHref: "/private-dining",
  },
  {
    slug: "christmas-in-covent-garden",
    title: "Christmas in Covent Garden: Gather at Olea Social",
    excerpt:
      "Christmas lunches, festive dinners and group gatherings with Mediterranean flavours on Upper St Martin's Lane.",
    image: "/images/blog-exterior.jpg",
    alt: "Olea Social shopfront lit up at night with festive decorations",
    date: "2026-10-20",
    intro: [
      "Covent Garden feels especially lively during the festive season. It's a place to meet before an evening out, catch up with friends and make time for a proper celebration. At Olea Social, Christmas dining begins with Mediterranean food and the pleasure of sharing a table.",
      "Located on Upper St Martin's Lane, a short walk from Covent Garden and Leicester Square, Olea Social is well placed for a Christmas lunch, dinner or group gathering in central London.",
    ],
    sections: [
      {
        heading: "Turn Christmas lunch into an occasion",
        body: [
          "A festive lunch can be the highlight of the working week. Bring colleagues together to mark the end of the year, or meet friends for an afternoon that stretches beyond a quick meal.",
          "Olea Social's menu draws inspiration from the food cultures of Turkey, Greece, Spain, Italy and Morocco. Its approach to Mediterranean dining makes it a natural setting for a relaxed celebration with people you enjoy spending time with.",
        ],
      },
      {
        heading: "Dinner plans in the heart of Covent Garden",
        body: [
          "If you're planning a Christmas dinner, location matters. Olea Social gives your guests a central place to meet, whether dinner is the main event or part of a bigger evening in London.",
          "Start with drinks, take your time over dinner and enjoy the company around the table. For an office Christmas party or a gathering with friends and family, share your preferred date and group size with the team so they can help you plan.",
        ],
      },
      {
        heading: "Find your way to celebrate",
        body: [
          "Every group has its own idea of a good Christmas meal. Some want a long lunch; others are looking forward to an evening of conversation, Mediterranean flavours and Christmas drinks. Olea Social offers a setting for both.",
        ],
      },
    ],
    outro: "Planning a festive gathering? Explore Olea Social's menus and send an enquiry.",
  },
];
