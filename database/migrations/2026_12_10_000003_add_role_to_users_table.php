<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->string('role', 32)->default('user')->after('email');
        });

        // Promote Kirti Sharma (or first registered owner) to Master / Root ID
        $master = DB::table('users')
            ->where('email', 'kirtishmaki29@gmail.com')
            ->first() ?? DB::table('users')->orderBy('id')->first();

        if ($master) {
            DB::table('users')
                ->where('id', $master->id)
                ->update(['role' => 'master']);
        }
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn('role');
        });
    }
};
