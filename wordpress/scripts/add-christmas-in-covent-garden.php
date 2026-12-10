<?php
/**
 * Publishes the December 2026 blog post "Christmas in Covent Garden" with its cover photo.
 * The text is the client's, copied exactly from "Christmas in Covent Garden.docx". The search title,
 * excerpt and alt text are ours.
 *
 * Local:  docker compose run --rm -T cli wp eval-file /scripts/add-christmas-in-covent-garden.php --user="$WP_ADMIN_USER"
 * Server: wp eval-file add-christmas-in-covent-garden.php <path to the photo> --user=<admin>
 * The photo defaults to the site's copy, public/images/blog-christmas-in-covent-garden.jpg, as mounted in Docker.
 *
 * Safe to run again: it updates its own post and reuses the photo it uploaded. It stops if a post it
 * didn't create already has the slug. Builds the post as a draft and publishes it last, so a failed run
 * never puts a half-made post on the site.
 */

require_once ABSPATH . 'wp-admin/includes/file.php';
require_once ABSPATH . 'wp-admin/includes/media.php';
require_once ABSPATH . 'wp-admin/includes/image.php';

const OLEA_CCG_SLUG = 'christmas-in-covent-garden-things-to-do';
const OLEA_CCG_DATE = '2026-12-10 00:00:00';
// Marks the post this script owns (the older post at /blog/christmas-in-covent-garden is a different one).
const OLEA_CCG_SOURCE = 'add-christmas-in-covent-garden';
const OLEA_CCG_PHOTO_NAME = 'christmas-in-covent-garden.jpg';
const OLEA_CCG_ALT = 'Olea Social dining room at Christmas, with a decorated tree beside a green velvet booth';
const OLEA_CCG_RESTAURANT = 'restRef=334638';
const OLEA_CCG_BOOKING = 'https://www.opentable.co.uk/booking/restref/availability?lang=en-GB&restRef=334638&otSource=Restaurant%20website';

$title = 'Christmas in Covent Garden';
$meta_title = 'Christmas in Covent Garden: Things to Do | Olea Social';
$excerpt = 'Explore the Covent Garden Christmas tree, the Apple Market and the Seven Dials lights, then settle in for festive Mediterranean dining at Olea Social.';
$intro = 'A festive lunch or dinner at Olea Social offers a wonderful occasion to spend time in Covent Garden. If you’re joining us this December, allow a little time before or after your reservation to explore the neighbourhood. From the Christmas tree and the Apple Market to the lights of Seven Dials, there is plenty to enjoy within a short walk of our restaurant.';
$outro = 'Reserve Your Festive Table at Olea Social';

// Each section is [heading, paragraphs]. Paragraphs are HTML: <em> for show titles, <strong> as in the document.
$sections = [
    ['See the Covent Garden Christmas tree', [
        'The 50-foot Christmas tree makes a fitting first stop, particularly if you’re meeting guests arriving from different parts of London. Adorned with lights and baubles, the spruce is especially striking after dusk. Through 31 December, daily snow flurries take place by the tree between midday and 9 pm.',
    ]],
    ['Browse the Apple Market and discover the Forest of Theatre', [
        'Step inside the Market Building to see the oversized bells and baubles suspended above the walkways. The Apple Market is well worth a visit if you’re looking for a distinctive gift, with antiques on Mondays and handcrafted pieces throughout the rest of the week.',
        'While you’re there, take time to see the <strong>Forest of Theatre</strong>, a free installation of Christmas trees inspired by West End productions including <em>MAMMA MIA!</em>, <em>SIX</em> and <em>My Neighbour Totoro</em>. The display runs until 3 January 2027.',
    ]],
    ['Discover Seven Dials and Neal’s Yard', [
        'As evening approaches, take a walk through the cobbled streets of Seven Dials beneath the festive lights. Turn into Neal’s Yard along the way to see its colourful façades tucked away in a small courtyard. Both are easily explored at a leisurely pace before dinner.',
    ]],
    ['Step inside the Royal Opera House', [
        'For a closer look at Covent Garden’s theatrical heritage, the Royal Ballet and Opera offers guided tours of its landmark home. A 30-minute exhibition tour can fit comfortably around lunch, while families visiting from 13 December can look for <em>The Nutcracker</em> adventure tour, designed for children aged five to twelve.',
    ]],
    ['Join us for festive dining at Olea Social', [
        'After a morning at the market or a walk beneath the lights, we invite you to settle in at Olea Social. Our festive menu begins with Mediterranean starters served to share, followed by each guest’s choice of main course and dessert. The shared first course leaves time to catch up over a drink as the first plates make their way around the table.',
        'Whether you’re hosting an end-of-year lunch for colleagues or bringing family and friends together for dinner, we look forward to welcoming you to Olea Social this festive season.',
    ]],
];

// The same block markup as the other posts, so the editor opens it as headings and paragraphs.
$block = fn (string $name, string $html) => "<!-- wp:$name -->\n$html\n<!-- /wp:$name -->";
$content = implode("\n", array_merge(...array_map(fn (array $s) => [
    $block('heading', '<h2 class="wp-block-heading">' . $s[0] . '</h2>'),
    ...array_map(fn (string $p) => $block('paragraph', "<p>$p</p>"), $s[1]),
], $sections)));

// The closing link: the site's own booking link when it is for the same restaurant.
$booking = (string) get_field('booking_url', 'olea_settings');
$outro_href = str_contains($booking, OLEA_CCG_RESTAURANT) ? $booking : OLEA_CCG_BOOKING;
WP_CLI::log('Closing link: ' . ($outro_href === $booking ? 'the site settings booking link' : 'the OpenTable link from the document'));

$photo = $args[0] ?? '/public/images/blog-christmas-in-covent-garden.jpg';
if (!is_readable($photo)) WP_CLI::error("Missing photo: $photo");

// Find this script's post, and refuse to touch a post it didn't create.
global $wpdb;
$own = get_posts(['post_type' => 'post', 'post_status' => 'any', 'meta_key' => '_olea_source', 'meta_value' => OLEA_CCG_SOURCE, 'fields' => 'ids', 'numberposts' => -1]);
if (count($own) > 1) WP_CLI::error('More than one post is marked as this script’s: ' . implode(', ', $own) . '.');
$post_id = $own[0] ?? 0;
$holders = $wpdb->get_col($wpdb->prepare("SELECT ID FROM $wpdb->posts WHERE post_type = 'post' AND post_name = %s", OLEA_CCG_SLUG));
$others = array_diff(array_map('intval', $holders), [$post_id]);
if ($others) WP_CLI::error('Another post already has the slug ' . OLEA_CCG_SLUG . ': ' . implode(', ', $others) . '. Nothing was changed.');

// Same category as the reference post.
$reference = get_page_by_path('christmas-private-dining', OBJECT, 'post');
$categories = $reference ? wp_get_post_categories($reference->ID) : [(int) get_option('default_category')];

$dates = ['post_date' => OLEA_CCG_DATE, 'post_date_gmt' => get_gmt_from_date(OLEA_CCG_DATE), 'edit_date' => true];
$data = [
    'post_type' => 'post',
    'post_title' => $title,
    'post_name' => OLEA_CCG_SLUG,
    'post_content' => $content,
    'post_excerpt' => $excerpt,
    'post_category' => $categories,
] + $dates;

if ($post_id) {
    $result = wp_update_post(wp_slash(['ID' => $post_id] + $data), true);
    WP_CLI::log("Updating post $post_id.");
} else {
    $result = wp_insert_post(wp_slash($data + ['post_status' => 'draft', 'meta_input' => ['_olea_source' => OLEA_CCG_SOURCE]]), true);
    WP_CLI::log("Created draft post $result.");
}
if (is_wp_error($result)) WP_CLI::error($result->get_error_message());
$post_id = (int) $result;
if (get_post($post_id)->post_name !== OLEA_CCG_SLUG) WP_CLI::error("Post $post_id did not get the slug " . OLEA_CCG_SLUG . '.');

// The photo: uploaded once, recognised afterwards by its checksum.
$checksum = md5_file($photo);
$existing = get_posts(['post_type' => 'attachment', 'post_status' => 'inherit', 'meta_key' => '_olea_checksum', 'meta_value' => $checksum, 'fields' => 'ids', 'numberposts' => 1]);
$photo_id = $existing[0] ?? 0;
if (!$photo_id) {
    // Sideloading moves the file it is given, so hand it a copy.
    $tmp = wp_tempnam(OLEA_CCG_PHOTO_NAME);
    copy($photo, $tmp);
    $photo_id = media_handle_sideload(['name' => OLEA_CCG_PHOTO_NAME, 'tmp_name' => $tmp], $post_id, $title);
    if (is_wp_error($photo_id)) {
        @unlink($tmp);
        WP_CLI::error($photo_id->get_error_message());
    }
    update_post_meta($photo_id, '_olea_checksum', $checksum);
    WP_CLI::log("Uploaded the photo as attachment $photo_id: " . wp_get_attachment_url($photo_id));
}
update_post_meta($photo_id, '_wp_attachment_image_alt', OLEA_CCG_ALT);
if (!set_post_thumbnail($post_id, $photo_id) && get_post_thumbnail_id($post_id) !== $photo_id) {
    WP_CLI::error("Could not set attachment $photo_id as the featured image.");
}

update_field('field_olea_post_meta_title', $meta_title, $post_id);
update_field('field_olea_post_intro', $intro, $post_id);
update_field('field_olea_post_outro', $outro, $post_id);
update_field('field_olea_post_outro_href', $outro_href, $post_id);

$result = wp_update_post(['ID' => $post_id, 'post_status' => 'publish'] + $dates, true);
if (is_wp_error($result)) WP_CLI::error($result->get_error_message());

$post = get_post($post_id);
WP_CLI::success(sprintf('Post %d (%s, %s, %s) with photo %d.', $post_id, $post->post_name, $post->post_status, $post->post_date, $photo_id));
