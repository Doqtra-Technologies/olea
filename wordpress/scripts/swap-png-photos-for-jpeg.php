<?php
/**
 * Points the two PNG photos' places at their JPEG copies, which are a tenth of the size:
 * the home promo that shows christmas-home.png and the What's On item "festive-season" (festive-card.png).
 * The JPEGs are separate media items marked _olea_replaces = the PNG's ID; the PNGs stay in the library.
 *
 * Run:  wp eval-file swap-png-photos-for-jpeg.php [revert] --user=<admin>
 * `revert` points both back at the PNGs. Safe to run again. It changes only these two image fields,
 * and stops without changing anything if either field holds an image it doesn't expect.
 */

$revert = ($args[0] ?? '') === 'revert';
const OLEA_SWAP_PNGS = ['christmas-home.png' => 4, 'festive-card.png' => 33];

// The JPEG copy of each PNG.
$jpeg = [];
foreach (OLEA_SWAP_PNGS as $name => $png) {
    if (get_post_mime_type($png) !== 'image/png') WP_CLI::error("Media $png is not the PNG $name.");
    $copies = get_posts(['post_type' => 'attachment', 'post_status' => 'inherit', 'meta_key' => '_olea_replaces', 'meta_value' => $png, 'fields' => 'ids', 'numberposts' => -1]);
    if (count($copies) !== 1 || get_post_mime_type($copies[0]) !== 'image/jpeg') WP_CLI::error("Expected one JPEG copy of $name (media $png), found: " . implode(', ', $copies));
    $jpeg[$png] = $copies[0];
}

// Where each PNG is used: [label, PNG id, current image id, function that sets it].
$promos = get_field('field_olea_home_promos', 'olea_home', false) ?: [];
$promo_row = $promo_current = null;
foreach (array_values($promos) as $i => $row) {
    $image = (int) ($row['field_olea_home_promos_image'] ?? 0);
    if (in_array($image, [4, $jpeg[4]], true)) [$promo_row, $promo_current] = [$i + 1, $image];
}
if (!$promo_row) WP_CLI::error('No home promo shows christmas-home.png or its JPEG copy.');
$event = get_posts(['post_type' => 'olea_event', 'name' => 'festive-season', 'post_status' => 'any', 'fields' => 'ids', 'numberposts' => 1])[0] ?? 0;
if (!$event) WP_CLI::error('There is no What’s On item with the slug festive-season.');

$places = [
    ["home promo $promo_row", 4, $promo_current,
        fn (int $id) => update_sub_field(['field_olea_home_promos', $promo_row, 'field_olea_home_promos_image'], $id, 'olea_home')],
    ["What’s On item $event (festive-season)", 33, (int) get_field('field_olea_event_image', $event, false),
        fn (int $id) => update_field('field_olea_event_image', $id, $event)],
];

// Check both before changing either.
foreach ($places as [$label, $png, $current]) {
    if (!in_array($current, [$png, $jpeg[$png]], true)) WP_CLI::error("$label shows media $current, not $png or {$jpeg[$png]}. Nothing was changed.");
}

$changed = false;
foreach ($places as [$label, $png, $current, $set]) {
    $target = $revert ? $png : $jpeg[$png];
    if ($current === $target) {
        WP_CLI::log("$label already shows media $target.");
        continue;
    }
    $set($target);
    $changed = true;
    WP_CLI::log("$label: media $current -> $target (" . wp_basename(get_attached_file($target)) . ').');
}

// Tell the site to refresh (update_field doesn't trigger it the way saving in the editor does).
if ($changed && function_exists('olea_queue_revalidate')) olea_queue_revalidate();
WP_CLI::success($changed ? ($revert ? 'Both places show the PNGs again.' : 'Both places show the JPEG copies.') : 'Nothing to change.');
