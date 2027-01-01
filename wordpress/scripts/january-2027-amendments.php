<?php
/**
 * The client's amendments of 29 December 2026 ("OLEA SOCIAL.docx"):
 *   1. removes the home promo "Christmas at Olea Social"
 *   2. gives the home promo "Lunch at Olea Social" its new photo
 *   3. adds the What's On item "Before the Curtain Rises at Olea Social", linked to the Pre-Theatre menu
 * The item's text is the client's, copied exactly. The alt texts are ours.
 * The festive item and the menu page notice need no change: both ended by themselves after 31 December.
 *
 * Local:  docker compose run --rm -T cli wp eval-file /scripts/january-2027-amendments.php --user="$WP_ADMIN_USER"
 * Server: wp eval-file january-2027-amendments.php <folder with the two photos> --user=<admin>
 * The folder defaults to the site's public/images, as mounted in Docker.
 *
 * Safe to run again. It checks everything first and stops without changing anything if something is not as expected.
 */

require_once ABSPATH . 'wp-admin/includes/file.php';
require_once ABSPATH . 'wp-admin/includes/media.php';
require_once ABSPATH . 'wp-admin/includes/image.php';

const OLEA_JAN_SOURCE = 'january-2027-amendments';
const OLEA_JAN_SLUG = 'pre-theatre-dining';

$dir = rtrim($args[0] ?? '/public/images', '/');
$lunch_photo = ["$dir/lunch-at-olea-2027.jpg", 'Friends sharing lamb shank, grilled kofte, moussaka and couscous with red wine at a marble table'];
$theatre_photo = ["$dir/pre-theatre-dining.jpg", 'Guest cutting into a baked moussaka in tomato sauce, with a glass of red wine on a marble table'];

$title = 'Before the Curtain Rises at Olea Social';
$summary = "Make dining part of your West End experience at Olea Social. Located in the heart of Covent Garden, just moments from London's most iconic theatres, our pre-theatre menu brings together authentic Mediterranean flavours, carefully selected ingredients and a modern culinary touch.";
$details = "Whether you're heading to a musical, a play or a special performance, join us for a memorable dining experience in a warm and stylish setting before the curtain rises.";

// Check everything before changing anything.
foreach ([$lunch_photo, $theatre_photo] as [$file]) {
    if (!is_readable($file)) WP_CLI::error("Missing photo: $file");
}
$promos = array_values(get_field('field_olea_home_promos', 'olea_home', false) ?: []);
$is = fn (string $name) => fn (array $row) => trim($row['field_olea_home_promos_title'] ?? '') === $name;
$lunch = array_filter($promos, $is('Lunch at Olea Social'));
if (count($lunch) !== 1) WP_CLI::error('Expected one home promo titled "Lunch at Olea Social", found ' . count($lunch) . '. Nothing was changed.');
$menu = get_page_by_path('pre-theatre', OBJECT, 'olea_menu');
if (!$menu || $menu->post_status !== 'publish') WP_CLI::error('There is no published menu with the slug pre-theatre. Nothing was changed.');
$event = get_posts(['post_type' => 'olea_event', 'name' => OLEA_JAN_SLUG, 'post_status' => 'any', 'numberposts' => 1])[0] ?? null;
if ($event && get_post_meta($event->ID, '_olea_source', true) !== OLEA_JAN_SOURCE) {
    WP_CLI::error("What's On item {$event->ID} already has the slug " . OLEA_JAN_SLUG . '. Nothing was changed.');
}

/** Uploads a photo once, recognised afterwards by its checksum, and returns its media ID. */
$upload = function (array $photo): int {
    [$file, $alt] = $photo;
    $checksum = md5_file($file);
    $id = get_posts(['post_type' => 'attachment', 'post_status' => 'inherit', 'meta_key' => '_olea_checksum', 'meta_value' => $checksum, 'fields' => 'ids', 'numberposts' => 1])[0] ?? 0;
    if (!$id) {
        // Sideloading moves the file it is given, so hand it a copy.
        $tmp = wp_tempnam(basename($file));
        copy($file, $tmp);
        $id = media_handle_sideload(['name' => basename($file), 'tmp_name' => $tmp]);
        if (is_wp_error($id)) {
            @unlink($tmp);
            WP_CLI::error($id->get_error_message());
        }
        update_post_meta($id, '_olea_checksum', $checksum);
        WP_CLI::log("Uploaded media $id: " . wp_get_attachment_url($id));
    }
    update_post_meta($id, '_wp_attachment_image_alt', $alt);
    return (int) $id;
};
$lunch_id = $upload($lunch_photo);
$theatre_id = $upload($theatre_photo);

// 1 and 2: the home promos. The old values are logged so they can be put back by hand.
$promos[array_key_first($lunch)]['field_olea_home_promos_image'] = $lunch_id;
$kept = array_values(array_filter($promos, fn (array $row) => !$is('Christmas at Olea Social')($row)));
WP_CLI::log('Home promos before: ' . wp_json_encode(get_field('field_olea_home_promos', 'olea_home', false)));
update_field('field_olea_home_promos', $kept, 'olea_home');
WP_CLI::log(sprintf('Home promos: %d before, %d now. Lunch shows media %d.', count($promos), count($kept), $lunch_id));

// 3: the What's On item, filled in as a draft and published last.
$event_id = $event->ID ?? wp_insert_post(wp_slash([
    'post_type' => 'olea_event',
    'post_title' => $title,
    'post_name' => OLEA_JAN_SLUG,
    'post_status' => 'draft',
    'menu_order' => 0,
    'meta_input' => ['_olea_source' => OLEA_JAN_SOURCE],
]), true);
if (is_wp_error($event_id)) WP_CLI::error($event_id->get_error_message());
foreach ([
    'category' => 'Menus',
    // Not on the home page: the client asked for the What's On row there to go.
    'show_on_home' => 0,
    'summary' => $summary,
    'details' => $details,
    'image' => $theatre_id,
    'menu' => $menu->ID,
] as $name => $value) {
    update_field("field_olea_event_$name", $value, $event_id);
}
$result = wp_update_post(['ID' => $event_id, 'post_status' => 'publish'], true);
if (is_wp_error($result)) WP_CLI::error($result->get_error_message());

// update_field doesn't tell the site to refresh the way saving in the editor does.
if (function_exists('olea_queue_revalidate')) olea_queue_revalidate();
WP_CLI::success("What's On item $event_id (" . get_post($event_id)->post_name . ') is published.');
